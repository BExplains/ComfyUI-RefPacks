// A File-like source backed by byte reads from this same ComfyUI installation.
export async function nodeFile(query) {
  const source = new URLSearchParams(query);
  for (const key of [...source.keys()]) if (!["kind", "filename", "token"].includes(key)) source.delete(key);
  if (!["kind", "token"].some(key => source.has(key))) return;
  const root = new URL("../inspect/", location.href);
  async function request(path, params) {
    const response = await fetch(new URL(path + "?" + params, root), { cache: "no-store" });
    if (!response.ok) throw new Error(await response.text());
    return response;
  }
  const info = await (await request("info", source)).json();
  return {
    ...info,
    async defaults(change) {
      if (source.get("kind") !== "asset" || source.has("token")) return;
      const response = await fetch(new URL("defaults?" + source, root), change
        ? { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify(change) }
        : { cache: "no-store" });
      if (!response.ok) throw new Error(await response.text());
      return response.json();
    },
    async video(entry) {
      const params = new URLSearchParams(source);
      params.set("entry", entry);
      return (await request("video", params)).blob();
    },
    slice(start, end) {
      return { async arrayBuffer() {
        const params = new URLSearchParams(source);
        params.set("start", start);
        params.set("end", end);
        return (await request("read", params)).arrayBuffer();
      } };
    },
  };
}
