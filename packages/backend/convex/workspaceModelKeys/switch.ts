/** Exactly "on" means a workspace can save a model key and a reply can read
 *  it. Unset, blank, or anything else is off. Checked when saving and again
 *  right before a request. While off, nothing is shown and the cipher is
 *  not read. */
export function companyKeyOn(): boolean {
  return process.env.FES_COMPANY_KEY === "on";
}
