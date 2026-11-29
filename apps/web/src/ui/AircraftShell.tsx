"use client";

import { createContext, useContext } from "react";

export type AircraftShell = { id: string; tail: string };

const Ctx = createContext<AircraftShell | null>(null);

/** The open aircraft, for the shell states rendered inside its binder (not-found, error, loading; 03 §16). */
export function AircraftShellProvider({ value, children }: { value: AircraftShell; children: React.ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAircraftShell(): AircraftShell | null {
  return useContext(Ctx);
}
