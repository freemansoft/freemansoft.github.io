// Which build of the app is running, for the status bar. tools/publish-pages.sh writes version.txt
// next to the published page, one line:
//   maestro-webusb-control-center f96a8d6 (main), published 2026-12-05T03:09:29Z
// (the commit gets "+uncommitted" when published with local changes). A copy run from web/ has
// no version.txt, so it shows as a local build.

const REPO = "https://github.com/freemansoft/maestro-webusb-control-center";

// The commit, branch and publish time in a version.txt line, or null if it isn't one.
export function parseBuild(text) {
  const m = /^maestro-webusb-control-center ([0-9a-f]{7,40})(\+uncommitted)? \(([^)]+)\), published (\S+)/.exec(text.trim());
  if (!m) return null;
  const published = new Date(m[4]);
  return {
    commit: m[1], uncommitted: !!m[2], branch: m[3],
    published: Number.isNaN(published.getTime()) ? null : published,
  };
}

// Fill el with "build <commit> · <date>", the commit linking to it on GitHub, or "local build".
export async function showBuild(el) {
  let build = null;
  try {
    const r = await fetch("version.txt", { cache: "no-store" });
    if (r.ok) build = parseBuild(await r.text());
  } catch {
    // offline or not served: treated as a local build
  }
  if (!build) {
    el.textContent = "local build";
    el.title = "Not a published copy: no version.txt next to the page";
    return;
  }
  const link = Object.assign(document.createElement("a"), {
    href: `${REPO}/commit/${build.commit}`, target: "_blank", rel: "noopener", textContent: build.commit,
  });
  const date = build.published?.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  el.replaceChildren("build ", link, (build.uncommitted ? " + local changes" : "") +
    (build.branch !== "main" ? ` (${build.branch})` : "") + (date ? ` · ${date}` : ""));
  el.title = `Published ${build.published?.toLocaleString() ?? ""} from ${build.branch}` +
    (build.uncommitted ? ", with changes not yet committed" : "");
}
