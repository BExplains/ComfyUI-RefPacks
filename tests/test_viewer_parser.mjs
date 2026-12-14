import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { inspect, frame, audio, tokenFields } from "../web/viewer/refpack.mjs";
import { example } from "../web/viewer/example.mjs";
import { frameTimes, frameDelay } from "../web/viewer/playback.mjs";

test("cached playback uses sampled timestamps and the remaining clip duration", () => {
  const times = frameTimes({ timestamps: [.2, .7, 1.2], fps: 24 }, 3);
  times.forEach((time, i) => assert.ok(Math.abs(time - i / 2) < 1e-9));
  assert.equal(frameDelay([0, .5], 0, 22 / 24), .5);
  assert.equal(frameDelay([0, .5], 1, 22 / 24), 22 / 24 - .5);
  assert.deepEqual(frameTimes({ fps: 24, frame_count: 24 }, 3), [0, 1 / 3, 2 / 3]);
  assert.deepEqual(frameTimes({}, 2), [0, .5]);
  assert.equal(frameDelay([0, 0], 0), .016);
});

function file(header, payload = []) {
  const data = Buffer.from(typeof header === "string" ? header : JSON.stringify(header));
  const prefix = Buffer.alloc(8);
  prefix.writeBigUInt64LE(BigInt(data.length));
  return new File([prefix, data, ...payload], "fixture.safetensors");
}
function asset(entries, tensors, payload, overrides = {}) {
  return file({ __metadata__: { bexplains_refpack: JSON.stringify({
    format: "bexplains.refpack", version: 1, name: "Fixture", target: "h3_video", entries, ...overrides,
  }) }, ...tensors }, payload);
}
test("reference sets preserve saved order, mappings and mixed image dimensions", async () => {
  const pack = await inspect(example());
  assert.deepEqual(pack.issues, []);
  assert.deepEqual(pack.entries.map(entry => entry.slot), ["<Picture 1>", "<Picture 2>", "<Audio 1>"]);
  assert.equal(pack.groups[0].role, "<Location 1>");
  for (const [index, dimensions] of [[0, [224, 128]], [1, [128, 192]]]) {
    const result = await frame(pack, pack.entries[index], 0, 500);
    assert.deepEqual([result.width, result.height], dimensions);
  }
  assert.equal(pack.entries[2].record.source_sample_rate, 48000);
  assert.equal(pack.entries[2].wave, undefined);
});
test("BF16 video frame selection and saved token metadata", async () => {
  const pixels = Buffer.alloc(12);
  [0x3f80, 0, 0, 0, 0x3f00, 0x3f80].forEach((value, i) => pixels.writeUInt16LE(value, i * 2));
  const pack = await inspect(asset([{ kind: "video", latent_key: "z", vision_key: "pixel", timestamps: [0, .5], token_count: 19 }], {
    z: { dtype: "F16", shape: [1, 24, 1, 1, 1], data_offsets: [0, 48] },
    pixel: { dtype: "BF16", shape: [2, 1, 1, 3], data_offsets: [48, 60] },
  }, [Buffer.alloc(48), pixels]));
  assert.deepEqual(pack.issues, []);
  assert.deepEqual(tokenFields(pack.entries[0].record), [["token_count", 19]]);
  assert.deepEqual([...(await frame(pack, pack.entries[0], 0, 500)).rgba], [255, 0, 0, 255]);
  assert.deepEqual([...(await frame(pack, pack.entries[0], 1, 500)).rgba], [0, 128, 255, 255]);
});
test("explicit stereo waveform generates correctly interleaved WAV", async () => {
  const pack = await inspect(asset([{ kind: "audio", audio_latent_key: "z", ref_audio_t: 1, waveform_key: "wave", sample_rate: 48000 }], {
    z: { dtype: "F32", shape: [1, 32, 2, 1], data_offsets: [0, 256] },
    wave: { dtype: "F32", shape: [1, 2, 2], data_offsets: [256, 272] },
  }, [new Float32Array(64), new Float32Array([.25, -.25, .5, -.5])]));
  assert.deepEqual(pack.issues, []);
  const buffer = Buffer.from(await (await audio(pack, pack.entries[0])).blob.arrayBuffer());
  assert.equal(buffer.toString("ascii", 0, 4), "RIFF");
  assert.equal(buffer.readUInt16LE(22), 2);
  assert.equal(buffer.readUInt32LE(24), 48000);
  assert.deepEqual([44,46,48,50].map(offset => buffer.readInt16LE(offset)), [8192,16384,-8192,-16384]);
});
test("malformed and unsupported fields are explicit", async () => {
  const pack = await inspect(asset([{ kind: "image", vision_key: "missing", latent_key: "z", token_count: -1, unknown_field: true }], {
    z: { dtype: "F32", shape: [1, 24, 1, 1], data_offsets: [0, 96] },
    overlap: { dtype: "U8", shape: [8], data_offsets: [92, 100] },
    pastEnd: { dtype: "U8", shape: [1], data_offsets: [100, 101] },
  }, [Buffer.alloc(100)]));
  for (const term of ["vision_key", "token_count", "unknown_field", "overlap", "pastEnd"]) assert.ok(pack.issues.some(issue => issue.field.includes(term)), term);
  assert.equal(pack.tensors.get("z").valid, false);
  await assert.rejects(inspect(file('{"__metadata__":{},"__metadata__":{}}')), /duplicate key/);
  await assert.rejects(inspect(asset([], {}, [], { version: 2 })), /Unsupported RefPack/);
  await assert.rejects(inspect(new File([Buffer.alloc(5)], "short.safetensors")), /too short/);
});
test("real assets decode without diagnostics", { skip: !process.env.REFPACK_QA }, async () => {
  for (const [path, width, height] of JSON.parse(process.env.REFPACK_QA)) {
    const pack = await inspect(new File([await readFile(path)], "input.safetensors"));
    assert.deepEqual(pack.issues, []);
    assert.deepEqual(pack.entries.map(entry => entry.slot), ["<Picture 1>", "<Picture 2>", "<Picture 3>"]);
    for (const entry of pack.entries) {
      const result = await frame(pack, entry, 0, 1200);
      assert.deepEqual([result.width, result.height, result.clipped], [width, height, false]);
      assert.ok(result.rgba.some((value, i) => i % 4 !== 3 && value > 0));
    }
  }
});

test("official refpacks.* pack keys are recognized; other header keys stay additional metadata", async () => {
  const entries = [];
  const make = extra => file({ __metadata__: { ...extra, bexplains_refpack: JSON.stringify({
    format: "bexplains.refpack", version: 1, name: "Fixture", target: "h3", entries }) } });
  const known = await inspect(make({ "refpacks.default_role": "character", "refpacks.default_alias": "Dip" }));
  assert.deepEqual(known.issues.filter(issue => issue.field.startsWith("__metadata__")), []);
  const bad = await inspect(make({ "refpacks.default_role": "villain", "mypizzajoint.crust": "thin" }));
  const fields = Object.fromEntries(bad.issues.filter(issue => issue.field.startsWith("__metadata__")).map(issue => [issue.field, issue.type]));
  assert.deepEqual(fields, { "__metadata__.refpacks.default_role": "Malformed", "__metadata__.mypizzajoint.crust": "Unsupported" });
});
