/** Clerk keeps a first and a last name, but people type one. Everything after
 *  the first word goes in the last name, so the two still read as typed. */
export function nameParts(fullName: string): { firstName?: string; lastName?: string } {
  const [firstName, ...rest] = fullName.split(/\s+/).filter(Boolean);
  if (!firstName) return {};
  return rest.length > 0 ? { firstName, lastName: rest.join(" ") } : { firstName };
}
