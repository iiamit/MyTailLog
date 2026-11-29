import { notFound } from "next/navigation";

/**
 * Any address inside an aircraft that no screen serves (a typo, a stale link). The proxy sends these here instead of to
 * the public site's 404, so the owner gets the binder's Not found with the rail and "Go to {tail}" (03 §16).
 */
export default function AircraftAddressMissing() {
  notFound();
}
