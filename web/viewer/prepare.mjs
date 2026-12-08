// Use existing grouping/inspection output nodes as temporary queue terminals.
// Nothing is added to the user's graph or written to a pack file.
export function preparationPrompt(output, targetId) {
  targetId = String(targetId);
  const selected = {};
  const visiting = new Set();
  function visit(id) {
    if (visiting.has(id)) throw new Error("The preparation inputs contain a cycle.");
    if (selected[id]) return;
    const node = output[id];
    if (!node) throw new Error("The selected RefPack node is not available in the executable workflow.");
    visiting.add(id);
    for (const value of Object.values(node.inputs ?? {})) {
      if (Array.isArray(value) && value.length === 2 && typeof value[0] === "string" && Number.isInteger(value[1])) visit(value[0]);
    }
    visiting.delete(id);
    selected[id] = node;
  }
  visit(targetId);
  let suffix = 0;
  while (output[`refpacks_prepare_${suffix}`] || output[`refpacks_inspect_${suffix}`]) suffix++;
  const groupId = `refpacks_prepare_${suffix}`, inspectId = `refpacks_inspect_${suffix}`;
  selected[groupId] = { class_type: "BExplainsAddRefPack", inputs: { refpack: [targetId, 0], role: "reference" } };
  // A generic reference group accepts images, video and audio without changing the pack.
  selected[inspectId] = { class_type: "BExplainsInspectReferences", inputs: { references: [groupId, 0] } };
  return selected;
}

export async function prepareRefPack(node, app, api) {
  const root = app.rootGraph ?? app.graph;
  if (node.graph && root && node.graph !== root) {
    throw new Error("Prepare RefPack currently needs the encoder in the main workflow, outside a subgraph.");
  }
  const prompt = await app.graphToPrompt();
  const targetId = String(node.id);
  if (prompt.output[targetId]?.class_type !== node.comfyClass) throw new Error("The selected encoder is not present in this workflow.");
  const output = preparationPrompt(prompt.output, targetId);
  const queued = await api.queuePrompt(0, { output, workflow: prompt.workflow });
  if (!queued?.prompt_id) throw new Error("ComfyUI did not return a preparation job ID.");
  for (let attempt = 0; ; attempt++) {
    const response = await api.fetchApi(`/history/${encodeURIComponent(queued.prompt_id)}`, { cache: "no-store" });
    if (!response.ok) throw new Error("Could not read the RefPack preparation result.");
    const history = (await response.json())[queued.prompt_id];
    if (history?.status?.status_str === "error") {
      const failure = history.status.messages?.find(([type]) => type === "execution_error" || type === "execution_interrupted");
      throw new Error(failure?.[1]?.exception_message ?? "RefPack preparation was interrupted or failed. See the ComfyUI job details.");
    }
    if (history?.status?.completed) {
      const items = history.outputs?.[targetId]?.refpacks_viewer;
      if (!items?.length) throw new Error("Preparation finished without Viewer data. Restart ComfyUI to load the updated RefPacks backend.");
      node._refpacksViewer = items;
      return;
    }
    if (attempt > 0 && attempt % 10 === 0) {
      const queueResponse = await api.fetchApi("/queue", { cache: "no-store" });
      if (queueResponse.ok) {
        const queue = await queueResponse.json();
        if (![...(queue.queue_running ?? []), ...(queue.queue_pending ?? [])].some(item => item[1] === queued.prompt_id)) {
          throw new Error("The preparation job was removed from the queue. Prepare the RefPack again.");
        }
      }
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
}
