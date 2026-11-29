/** Signing certificate kinds (signing_credential.kind) and their labels, shared by both designs' settings. */
export const CREDENTIAL_KINDS = [
  ["private_pilot", "Private pilot"],
  ["commercial_pilot", "Commercial pilot"],
  ["airline_transport_pilot", "Airline transport pilot"],
  ["mechanic", "Mechanic (A&P)"],
] as const;
