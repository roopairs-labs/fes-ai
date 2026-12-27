"use client";

import { useEffect } from "react";
import { api } from "@whirl/backend/convex/_generated/api";
import { useMutation } from "convex/react";

import { keepDeviceContextReported } from "./device-context";

/** Keeps the signed-in person's timezone and locale on file while the app is open. */
export function useDeviceContextReport(isAuthenticated: boolean) {
  const report = useMutation(api.userContext.report);
  useEffect(() => {
    if (!isAuthenticated) return;
    return keepDeviceContextReported(report);
  }, [isAuthenticated, report]);
}
