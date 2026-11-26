"use client";

import { useQuery } from "@tanstack/react-query";
import { playerFetch } from "../lib/playerFetch";
import { usePortraitAccount } from "./usePortraitAccount";

export async function portraitRequest<T>(url: string, body?: unknown, method = "POST"): Promise<T> {
  const response = await playerFetch(url, body === undefined ? { cache: "no-store" } : {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("The arena returned an incomplete response. Please retry.");
  }
  if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "The arena couldn’t complete that action. Please retry.");
  return data as T;
}

export function usePortraitResource<T>(path: string, enabled = true, refetchInterval: number | false = false) {
  const account = usePortraitAccount();
  return useQuery({
    queryKey: ["portrait-resource", account.address?.toLowerCase(), path],
    enabled: enabled && account.connected && account.serviceReady,
    queryFn: () => portraitRequest<T>(`${path}${path.includes("?") ? "&" : "?"}address=${account.address}`),
    retry: false, refetchOnWindowFocus: true, refetchInterval,
  });
}
