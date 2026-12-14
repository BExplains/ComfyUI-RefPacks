import assert from "node:assert/strict";
import { applyMegapixelLimit, installMegapixelGuard, refreshMegapixelLimit } from "../web/viewer/limits.mjs";

const calls = [];
const widget = {
  name: "reference_megapixels", value: 2.0, options: { min: 0, max: 8 },
  inputEl: { value: "2.0", max: "8", addEventListener() {} },
  callback(value) { calls.push(value); },
};
const node = {
  widgets: [{ name: "filename", value: "a.safetensors" }, widget],
  graph: { change() {} },
  setDirtyCanvas() {},
  onWidgetChanged() {},
};
applyMegapixelLimit(node, widget, 0.3);
assert.equal(widget.options.max, 0.3);
assert.equal(widget.max, 0.3);
assert.equal(widget.inputEl.max, "0.3");
assert.equal(widget.value, 0.3);
assert.equal(widget.inputEl.value, "0.3");
assert.deepEqual(calls, [0.3]);

const aligned = {
  name: "reference_megapixels", value: 1.98, options: { min: 0, max: 8, step: 0.05 },
  inputEl: { value: "1.98", max: "8", addEventListener() {} },
  callback() {},
};
applyMegapixelLimit(node, aligned, 1.982464);
assert.equal(aligned.options.max, 2);
assert.equal(aligned.max, 2);
assert.equal(aligned.inputEl.max, "2");

const guardedCalls = [];
const guarded = {
  name: "reference_megapixels", value: 0.1, options: { max: 0.3 },
  inputEl: { value: "0.1", max: "0.3", addEventListener() {} },
  callback(value) { guardedCalls.push(value); },
};
const guardedNode = {
  widgets: [guarded], graph: { change() {} },
  setDirtyCanvas() {}, onWidgetChanged() {},
};
installMegapixelGuard(guardedNode);
guarded.callback(5);
assert.equal(guarded.value, 0.3);
assert.equal(guarded.inputEl.value, "0.3");
assert.deepEqual(guardedCalls, [0.3]);

const requests = [];
const api = {
  fetchApi(url) {
    requests.push(url);
    return Promise.resolve({ ok: true, json: async () => ({ megapixels: 0.25 }) });
  },
};
const fetched = {
  name: "reference_megapixels", value: 1.0, options: { min: 0, max: 8 },
  inputEl: { value: "1.0", max: "8", addEventListener() {} },
  callback() {},
};
const fetchedNode = {
  widgets: [{ name: "filename", value: "pack.safetensors" }, fetched],
  graph: { change() {} },
  setDirtyCanvas() {},
  onWidgetChanged() {},
};
await refreshMegapixelLimit(fetchedNode, api);
assert.match(requests[0], /\/refpacks\/inspect\/megapixels\?filename=pack\.safetensors$/);
assert.equal(fetched.options.max, 0.25);
assert.equal(fetched.max, 0.25);
assert.equal(fetched.inputEl.max, "0.25");
assert.equal(fetched.value, 0.25);
