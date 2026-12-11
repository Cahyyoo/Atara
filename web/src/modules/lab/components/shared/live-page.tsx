"use client";

import { useRouter } from "next/navigation";
import { useLiveData } from "@/modules/lab/hooks/use-live-data";

/** Keeps a page the server rendered up to date; `version` is the data's when it did. */
export function LivePage({ version }: { version: string }) {
  const router = useRouter();
  useLiveData(() => router.refresh(), { initialVersion: version });
  return null;
}
