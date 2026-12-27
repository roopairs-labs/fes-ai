"use client";

import { useState } from "react";

/** The last value that wasn't null, so a dialog keeps its words while it
 *  closes. */
export function useLatched<T>(value: T | null): T | null {
  const [latched, setLatched] = useState(value);
  if (value !== null && value !== latched) setLatched(value);
  return value ?? latched;
}
