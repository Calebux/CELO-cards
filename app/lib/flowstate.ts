import { decodeFunctionData, parseAbi, zeroAddress, type Address, type Hex } from "viem";

// GoodBuilders S5. Recipient verified against Flowstate's public recipients API
// on 2026-11-19. Pin both addresses; never accept a vote destination from a URL.
export const FLOW_COUNCIL = "0x889e0aadaa3f8b28a794ef70da147827c620a590" as Address;
export const ACTION_ORDER_RECIPIENT = "0x3b3e5efe7a6e26bd97c3aa5498056b39889b361d" as Address;
export const FLOW_CHAIN = 42220;
export const FLOW_URL = `https://flowstate.network/flow-councils/${FLOW_CHAIN}/${FLOW_COUNCIL}`;
export const FLOW_QUERY = `chainId=${FLOW_CHAIN}&councilId=${FLOW_COUNCIL}`;

// Minimal ABI from flow-state-coop/platform/src/lib/abi/flowCouncil.ts.
export const FLOW_ABI = parseAbi([
  "function getVoter(address) view returns ((address account, uint96 votingPower, (uint160 recipientId, uint96 amount)[] votes) voter)",
  "function getVotes(address) view returns ((address recipient, uint96 amount)[])",
  "function getRecipient(address) view returns ((address account, uint96 votes) recipient)",
  "function maxVotingSpread() view returns (uint8)",
  "function vote((address recipient, uint96 amount)[] votes)",
]);
export type FlowVote = { recipient: Address; amount: bigint };
export type FlowMetadata = { communityVotes: number; recipients: { address: Address; name: string | null }[] };
export type FlowSnapshot = { votingPower: bigint; votes: readonly FlowVote[]; maxSpread: number; verified: boolean; recipientActive: boolean };

// Exact interoperable message from Flowstate's lib/claimMessage.ts. It claims
// council membership only; casting a ballot requires a separate transaction.
export function flowClaimMessage(address: Address, issuedAt: number) {
  const timestamp = new Date(Math.floor(issuedAt / 1000) * 1000).toISOString().replace(/\.\d+Z$/, "Z");
  return ["Claim voting rights in this Flow Council.", "", `Council: ${FLOW_COUNCIL}`, `Chain: ${FLOW_CHAIN}`, `Wallet: ${address.toLowerCase()}`, `Issued at: ${timestamp}`].join("\n");
}

export function flowAllocation(snapshot: FlowSnapshot) {
  const current = snapshot.votes.find(v => v.recipient.toLowerCase() === ACTION_ORDER_RECIPIENT)?.amount ?? 0n;
  const other = snapshot.votes.filter(v => v.recipient.toLowerCase() !== ACTION_ORDER_RECIPIENT && v.recipient !== zeroAddress);
  const otherTotal = other.reduce((sum, vote) => sum + vote.amount, 0n);
  const maximum = snapshot.votingPower > otherTotal ? snapshot.votingPower - otherTotal : 0n;
  return { current, other, otherTotal, maximum };
}

export function buildFlowVote(snapshot: FlowSnapshot, input: string): FlowVote[] {
  if (!snapshot.verified) throw new Error("Complete GoodDollar verification before voting.");
  if (!snapshot.recipientActive) throw new Error("Action Order is not accepting votes in this council right now.");
  if (snapshot.votingPower <= 0n) throw new Error("Claim your voting rights first.");
  if (!/^\d{1,29}$/.test(input)) throw new Error("Enter a whole number of votes.");
  const amount = BigInt(input), { current, other, maximum } = flowAllocation(snapshot);
  if (amount <= 0n || amount > maximum) throw new Error(`Choose between 1 and ${maximum} votes. Your other allocations stay in place.`);
  if (amount === current) throw new Error("Your ballot already assigns this many votes to Action Order.");
  if (snapshot.maxSpread > 0 && other.filter(v => v.amount > 0n).length + 1 > snapshot.maxSpread) throw new Error("Your ballot already uses the council’s project limit. Edit your other allocations on Flowstate first.");
  // vote() changes only recipients supplied. Sending just our pinned recipient
  // preserves every other allocation, including ones absent from the indexer.
  return [{ recipient: ACTION_ORDER_RECIPIENT, amount }];
}

export function flowSnapshotKey(snapshot: FlowSnapshot) {
  return [snapshot.votingPower, snapshot.maxSpread, snapshot.verified, snapshot.recipientActive,
    ...snapshot.votes.map(v => `${v.recipient.toLowerCase()}:${v.amount}`).sort()].join("|");
}

export function matchesFlowVoteTransaction(address: Address, amount: string, tx: { from: Address; to: Address | null; input: Hex; value: bigint }) {
  try {
    const decoded = decodeFunctionData({ abi: FLOW_ABI, data: tx.input });
    const entries = decoded.functionName === "vote" ? decoded.args[0] : [];
    return tx.from.toLowerCase() === address.toLowerCase() && tx.to?.toLowerCase() === FLOW_COUNCIL && tx.value === 0n && entries.length === 1 && entries[0].recipient.toLowerCase() === ACTION_ORDER_RECIPIENT && entries[0].amount.toString() === amount;
  } catch { return false; }
}
