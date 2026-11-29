import { notFound } from "next/navigation";

/** Any new-design address outside an aircraft that no screen serves (under the hangar or account): the v2 Not found. */
export default function AddressMissing() {
  notFound();
}
