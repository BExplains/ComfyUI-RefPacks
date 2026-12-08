import test from "node:test";
import assert from "node:assert/strict";
import { preparationPrompt, prepareRefPack } from "../web/viewer/prepare.mjs";

const output = {
  "1": { class_type: "LoadImage", inputs: { image: "source.png" } },
  "2": { class_type: "VAELoader", inputs: { vae_name: "vae.safetensors" } },
  "3": { class_type: "BExplainsH3EncodeImages", inputs: { images: ["1", 0], vae: ["2", 0], name: "ad-hoc" } },
  "4": { class_type: "BExplainsAddRefPack", inputs: { refpack: ["3", 0], role: "character" } },
  "5": { class_type: "KSampler", inputs: { references: ["4", 0] } },
  "6": { class_type: "SaveImage", inputs: { images: ["5", 0] } },
  "7": { class_type: "UnknownUnrelatedNode", inputs: {} },
};

test("preparation queues only the producer, dependencies and temporary output terminals", () => {
  const before = structuredClone(output);
  const prompt = preparationPrompt(output, 3);
  assert.deepEqual(Object.keys(prompt), ["1", "2", "3", "refpacks_prepare_0", "refpacks_inspect_0"]);
  assert.deepEqual(prompt.refpacks_prepare_0.inputs.refpack, ["3", 0]);
  assert.equal(prompt.refpacks_inspect_0.class_type, "BExplainsInspectReferences");
  assert.deepEqual(output, before, "Do not mutate the workflow or mark encoders as output nodes");
});

test("invalid producers and input cycles fail before queue submission", () => {
  assert.throws(() => preparationPrompt(output, "missing"), /not available/);
  assert.throws(() => preparationPrompt({ a: { inputs: { input: ["b", 0] } }, b: { inputs: { input: ["a", 0] } } }, "a"), /cycle/);
});

test("prepare uses the normal queue and restores Viewer data from cached job history", async () => {
  const graph = {};
  const node = { id: 3, comfyClass: "BExplainsH3EncodeImages", graph };
  const workflow = { nodes: [] };
  let submitted;
  const app = { rootGraph: graph, async graphToPrompt() { return { output, workflow }; } };
  const api = {
    async queuePrompt(position, prompt) { submitted = { position, prompt }; return { prompt_id: "job" }; },
    async fetchApi(path) {
      assert.equal(path, "/history/job");
      return { ok: true, async json() { return { job: { status: { completed: true }, outputs: { "3": { refpacks_viewer: [{ token: "ready" }] } } } }; } };
    },
  };
  await prepareRefPack(node, app, api);
  assert.equal(submitted.position, 0);
  assert.equal(submitted.prompt.workflow, workflow);
  assert.equal(submitted.prompt.output["5"], undefined);
  assert.deepEqual(node._refpacksViewer, [{ token: "ready" }]);
});

test("execution errors are surfaced without claiming the pack is prepared", async () => {
  const node = { id: 3, comfyClass: "BExplainsH3EncodeImages" };
  const app = { async graphToPrompt() { return { output, workflow: {} }; } };
  const api = {
    async queuePrompt() { return { prompt_id: "failed" }; },
    async fetchApi() { return { ok: true, async json() { return { failed: { status: { status_str: "error", messages: [["execution_error", { exception_message: "VAE failed" }]] } } }; } }; },
  };
  await assert.rejects(prepareRefPack(node, app, api), /VAE failed/);
  assert.equal(node._refpacksViewer, undefined);
});
