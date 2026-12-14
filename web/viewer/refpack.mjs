export const media = { image: "Picture", video: "Video", audio: "Audio" };
const formats = { bexplains_refpack: "bexplains.refpack", bexplains_references: "bexplains.references" };
const bytes = { BOOL: 1, U8: 1, I8: 1, F8_E4M3: 1, F8_E5M2: 1, F8_E8M0: 1, I16: 2, U16: 2, F16: 2, BF16: 2,
  I32: 4, U32: 4, F32: 4, I64: 8, U64: 8, F64: 8, C64: 8 };
const floats = ["F16", "BF16", "F32", "F64"];
const limit = 96 * 1024 ** 2;
const subjects = new Set(["subject", "character", "item"]);
const aliases = { subject: "Subject", character: "Character", item: "Item", motion: "Motion", outfit: "Outfit", location: "Location", style: "Style" };
const validRoles = [...Object.keys(aliases), "reference", "audio", "video"];
const targets = ["h3", "h3_image", "h3_video"];
const waveformKeys = ["waveform_key", "audio_waveform_key"];
const pointers = ["latent_key", "vision_key", "audio_latent_key", ...waveformKeys];
const textFields = ["name", "label", "target", "source_target", "encoder_class", "source_file", "description", "frame_policy", "address", "alias"];
const common = [...textFields.slice(0, 7), "tags", "custom_metadata"];
const measures = ["duration_seconds", "fps", "source_sample_rate", "vae_sample_rate", "sample_rate", "channels", "ref_audio_t",
  "frame_count", "source_frame_count", "original_resampled_frames"];
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const count = value => Number.isSafeInteger(value) && value > 0;
export const tokenFields = record => Object.entries(record ?? {}).filter(([key]) => /token/i.test(key));
function json(source, location) {
  let data;
  try { data = JSON.parse(source); }
  catch { throw new Error(location + " is not valid JSON."); }
  const scopes = [];
  const colon = /\s*:/y;
  for (const token of source.matchAll(/"(?:[^"\\]|\\[\s\S])*"|[{}\[\]]/g)) {
    const value = token[0];
    if (value === "{") scopes.push(new Set());
    else if (value === "[") scopes.push(null);
    else if (value === "}" || value === "]") scopes.pop();
    else {
      colon.lastIndex = token.index + value.length;
      if (!scopes.at(-1) || !colon.test(source)) continue;
      const key = JSON.parse(value);
      if (scopes.at(-1).has(key)) throw new Error(location + " contains a duplicate key: " + key);
      scopes.at(-1).add(key);
    }
  }
  return data;
}

const packKeys = {
  "refpacks.default_role": value => validRoles.includes(value) || ["pose", "keyframe"].includes(value),
  "refpacks.default_alias": value => /^[^<>\n]{1,64}$/.test(value.trim()),
};

function fields(record, known, path, add) {
  for (const [key, value] of Object.entries(record)) {
    const name = path + "." + key;
    if (!known.includes(key) && !/token/i.test(key)) add("Unsupported", name, "Unrecognized field. Its value is available in Raw metadata.");
    if (textFields.includes(key) && typeof value !== "string" && !(key === "source_file" && value === null)) add("Malformed", name, "Expected text.");
    if (key === "tags" && typeof value !== "string" && !(Array.isArray(value) && value.every(tag => typeof tag === "string"))) add("Malformed", name, "Expected text or an array of tags.");
    if (measures.includes(key)) {
      const decimals = ["duration_seconds", "fps", "source_sample_rate", "vae_sample_rate"].includes(key);
      if (decimals ? !(Number.isFinite(value) && value > 0) : !count(value)) add("Malformed", name, "Expected a positive " + (decimals ? "number." : "integer."));
    }
    if (/(^|_)token_count$/i.test(key) && (!Number.isSafeInteger(value) || value < 0)) add("Malformed", name, "Expected a non-negative integer.");
  }
}

export async function inspect(file) {
  if (file.size < 8) throw new Error("File is too short for a safetensors header.");
  const prefix = new DataView(await file.slice(0, 8).arrayBuffer());
  const length = prefix.getBigUint64(0, true);
  if (length < 2n || length > 100_000_000n || length > BigInt(file.size - 8)) throw new Error("Invalid safetensors header length.");
  const dataStart = Number(length) + 8;
  let raw;
  try { raw = new TextDecoder("utf-8", { fatal: true }).decode(await file.slice(8, dataStart).arrayBuffer()); }
  catch { throw new Error("The safetensors header must contain valid UTF-8."); }
  if (!raw.startsWith("{")) throw new Error("The safetensors header must start with a JSON object.");
  const header = json(raw, "Safetensors header");
  const metadata = header.__metadata__;
  if (!object(metadata)) throw new Error("Safetensors metadata is missing or malformed.");
  const candidates = Object.keys(formats).filter(key => Object.hasOwn(metadata, key));
  if (!candidates.length) throw new Error("No BExplains RefPack or reference-set manifest was found.");
  if (candidates.length > 1) throw new Error("Both RefPack manifest types are present. The container is ambiguous.");
  const key = candidates[0];
  if (typeof metadata[key] !== "string") throw new Error("The RefPack manifest must be stored as JSON text.");
  const manifest = json(metadata[key], "RefPack manifest");
  if (!object(manifest) || manifest.format !== formats[key] || manifest.version !== 1) throw new Error("Unsupported RefPack format or version. Expected " + formats[key] + " version 1.");

  const issues = [];
  const add = (type, field, message) => {
    if (!issues.some(issue => issue.field === field && issue.message === message)) issues.push({ type, field, message });
  };
  const bundle = key === "bexplains_references";
  fields(manifest, ["format", "version", ...common, ...(bundle ? ["references"] : ["entries", "role", "role_id", "subject_id", "address", "addressing"])], "manifest", add);
  if (typeof manifest.name !== "string" || !manifest.name.trim()) add("Notice", "manifest.name", "No saved name. The filename is shown.");
  const extra = Object.fromEntries(Object.entries(metadata).filter(([name]) => name !== key));
  for (const [name, value] of Object.entries(extra)) {
    // Official pack keys (refpacks.*) that this version knows: a stored default role and alias.
    if (!bundle && typeof value === "string" && Object.hasOwn(packKeys, name)) {
      if (!packKeys[name](value)) add("Malformed", "__metadata__." + name, "Unknown value " + JSON.stringify(value) + ".");
      continue;
    }
    add(typeof value === "string" ? "Unsupported" : "Malformed", "__metadata__." + name,
      typeof value === "string" ? "Additional metadata is available in Raw metadata." : "Safetensors metadata values must be strings.");
  }

  const tensors = new Map();
  const ranges = [];
  for (const [name, record] of Object.entries(header)) {
    if (name === "__metadata__") continue;
    const path = "tensor " + name;
    const tensor = { name, record, valid: false };
    tensors.set(name, tensor);
    if (!object(record)) { add("Malformed", path, "Expected a tensor descriptor object."); continue; }
    const { dtype, shape, data_offsets: offsets } = record;
    tensor.dtype = typeof dtype === "string" ? dtype : undefined;
    if (Array.isArray(shape) && shape.every(n => Number.isSafeInteger(n) && n >= 0)) tensor.shape = shape;
    for (const name of Object.keys(record)) if (!["dtype", "shape", "data_offsets"].includes(name)) add("Unsupported", path + "." + name, "Unknown tensor descriptor field.");
    if (!Array.isArray(offsets) || offsets.length !== 2 || !offsets.every(n => Number.isSafeInteger(n) && n >= 0 && n <= file.size - dataStart) || offsets[1] < offsets[0]) {
      add("Malformed", path, "Invalid or out-of-bounds tensor offsets.");
      continue;
    }
    [tensor.start, tensor.end] = offsets;
    ranges.push(tensor);
    if (!tensor.shape) add("Malformed", path, "Invalid tensor shape.");
    else if (!tensor.dtype) add("Malformed", path, "Missing tensor data type.");
    else if (!Object.hasOwn(bytes, dtype)) add("Unsupported", path, "Unknown tensor type " + dtype + ".");
    else if (shape.reduce((product, n) => product * BigInt(n), BigInt(bytes[dtype])) !== BigInt(tensor.end - tensor.start)) add("Malformed", path, "Shape and data type do not match the stored byte length.");
    else tensor.valid = true;
  }
  let end = 0;
  let previous;
  for (const tensor of ranges.sort((a, b) => a.start - b.start || a.end - b.end)) {
    if (tensor.start < end) {
      tensor.valid = previous.valid = false;
      add("Malformed", "tensor " + tensor.name, "Byte range overlaps tensor " + previous.name + ".");
    } else if (tensor.start > end) add("Malformed", "safetensors data", "Unindexed bytes [" + end + ", " + tensor.start + ").");
    if (tensor.end >= end) {
      end = tensor.end;
      previous = tensor;
    }
  }
  if (end < file.size - dataStart) add("Malformed", "safetensors data", "Trailing bytes are not indexed by a tensor.");

  const set = bundle ? manifest.references : null;
  if (bundle && !object(set)) add("Malformed", "references", "Expected a reference set object.");
  if (object(set)) {
    fields(set, [...common, "groups", "merged_from"], "references", add);
    if (Object.hasOwn(set, "merged_from") && (!Array.isArray(set.merged_from) || !set.merged_from.every(object))) add("Malformed", "references.merged_from", "Expected metadata objects in an array.");
  }
  const target = bundle ? set?.target : manifest.target;
  if (typeof target !== "string" || !target.trim()) add("Malformed", "target", "Missing model target.");
  const h3 = targets.includes(target);
  const found = bundle ? set?.groups : [manifest];
  if (!Array.isArray(found) || !found.length) add("Malformed", "references.groups", "Expected one or more groups.");
  const counters = { image: 0, video: 0, audio: 0 };
  const groups = [];
  const entries = [];
  const used = new Set();
  const roleIds = new Set();
  const subjectIds = new Set();
  for (const [g, record] of (Array.isArray(found) ? found : []).entries()) {
    const path = bundle ? "groups[" + g + "]" : "manifest";
    if (!object(record)) { add("Malformed", path, "Expected a group object."); continue; }
    const group = { position: g + 1, record, entries: [] };
    groups.push(group);
    const { role, role_id: id, subject_id: explicit } = record;
    const groupTarget = record.target ?? record.source_target;
    if (bundle) {
      fields(record, [...common, "entries", "role", "role_id", "subject_id", "alias"], path, add);
      if (typeof groupTarget !== "string" || !groupTarget.trim()) add("Malformed", path + ".target", "Missing group target.");
      if (typeof record.name !== "string") add("Malformed", path + ".name", "Missing group name.");
    }
    if (bundle || role !== undefined || id !== undefined) {
      if (!validRoles.includes(role)) add("Unsupported", path + ".role", "Missing or unsupported reference role.");
      if (!count(id)) add("Malformed", path + ".role_id", "Expected a positive integer role ID.");
      if (validRoles.includes(role) && count(id)) {
        const identity = role + " " + id;
        if (roleIds.has(identity)) add("Malformed", path + ".role_id", "Duplicate role ID for " + role + ".");
        roleIds.add(identity);
        group.role = Object.hasOwn(aliases, role) ? "<" + aliases[role] + " " + id + ">" : identity;
      }
      if (subjects.has(role)) {
        const number = explicit === undefined && role === "subject" ? id : explicit;
        if (number == null && count(id)) group.legacy = true;
        else if (!count(number) || subjectIds.has(number) || (role === "subject" && number !== id)) add("Malformed", path + ".subject_id", "Invalid, duplicate, or inconsistent Subject ID.");
        else { group.subject = number; subjectIds.add(number); }
      } else if (explicit !== undefined) add("Unsupported", path + ".subject_id", "This role does not use a Subject ID.");
    }
    if (!Array.isArray(record.entries) || !record.entries.length) { add("Malformed", path + ".entries", "Expected at least one reference entry."); continue; }
    for (const [i, item] of record.entries.entries()) {
      const at = path + ".entries[" + i + "]";
      const entry = { path: at, position: entries.length + 1, inGroup: i + 1, group, record: object(item) ? item : {}, tensors: {} };
      entries.push(entry);
      group.entries.push(entry);
      if (!object(item)) { add("Malformed", at, "Expected an entry object."); continue; }
      fields(item, [...common, ...pointers, ...measures, "kind", "role", "timestamps", "frame_policy", "address", "addressing"], at, add);
      const kind = typeof item.kind === "string" && Object.hasOwn(media, item.kind) ? item.kind : undefined;
      entry.kind = kind;
      if (!kind) add("Unsupported", at + ".kind", "Missing or unsupported media kind.");
      if (kind && h3) entry.slot = "<" + media[kind] + " " + ++counters[kind] + ">";
      const expected = ["subject", "character", "item", "outfit", "location", "style"].includes(role) ? "image" : ["motion", "video"].includes(role) ? "video" : role === "audio" ? "audio" : null;
      if (expected && kind && expected !== kind) add("Malformed", at + ".kind", "The " + role + " role requires " + expected + " references.");
      for (const pointer of pointers.filter(pointer => Object.hasOwn(item, pointer))) {
        const name = item[pointer];
        if (typeof name !== "string" || !tensors.has(name)) add("Malformed", at + "." + pointer, "Pointer does not resolve to a stored tensor.");
        else {
          entry.tensors[pointer] = tensors.get(name);
          used.add(name);
          if ((pointer === "latent_key" || pointer === "vision_key") ? !["image", "video"].includes(kind) : kind !== "audio") {
            add("Unsupported", at + "." + pointer, "Tensor is unexpected for this entry kind.");
          }
        }
      }
      validateMedia(entry, targets.includes(groupTarget), groupTarget, add);
    }
  }
  for (const group of groups.filter(group => group.legacy)) {
    let number = 1;
    while (subjectIds.has(number)) number++;
    subjectIds.add(number);
    group.subject = number;
  }
  for (const [name] of tensors) if (!used.has(name)) add("Notice", "tensor " + name, "No reference entry uses this tensor.");
  return { file, dataStart, manifest, extra, name: typeof manifest.name === "string" && manifest.name.trim() ? manifest.name : file.name,
    groups, entries, tensors, target, bundle, h3, issues, add };
}

function validateMedia(entry, h3, target, add) {
  const { record, kind, tensors, path } = entry;
  const problem = (field, message, type = "Malformed") => add(type, path + "." + field, message);
  const latent = kind === "audio" ? tensors.audio_latent_key : tensors.latent_key;
  const shape = latent?.shape ?? [];
  const valid = latent?.valid && floats.includes(latent.dtype) && [4, 5].includes(shape.length) && shape.every(count);
  if (kind === "audio") {
    if (!valid) problem("audio_latent_key", "Expected a stored floating-point audio latent.");
    else if (h3) {
      if (shape.length !== 4 || shape[0] !== 1 || shape[1] !== 32 || shape[2] !== 2) problem("audio_latent_key", "Expected H3 layout [1, 32, 2, time].");
      if (record.ref_audio_t !== shape.at(-1)) problem("ref_audio_t", "Audio time steps must match the latent.");
    }
    if (h3 && target !== "h3_video") problem("kind", "H3 audio requires H3 Video (Ref2VA).");
    const waves = waveformKeys.filter(key => Object.hasOwn(record, key));
    const wave = tensors[waves[0]];
    if (waves.length > 1) problem("waveform", "Two waveform pointers make playback ambiguous.");
    else if (wave) {
      const [batch, channels, samples] = wave.shape ?? [];
      if (wave.valid && [...floats, "I16"].includes(wave.dtype) && wave.shape.length === 3 &&
          batch === 1 && [1, 2].includes(channels) && count(samples) && count(record.sample_rate) && record.sample_rate <= 384000 &&
          Math.max(wave.end - wave.start, channels * samples * 2) <= limit) entry.wave = wave;
      else problem("waveform", "Playback requires explicit mono or stereo PCM [1, channels, samples], a sample_rate up to 384 kHz, and at most 96 MiB.", "Unsupported");
    }
  } else if (kind === "image" || kind === "video") {
    if (!valid || shape[0] !== 1) problem("latent_key", "Expected a floating-point 4D or 5D latent for one reference.");
    else if (h3 && (shape[1] !== 24 || (kind === "image" && shape.length === 5 && shape[2] !== 1))) problem("latent_key", "Expected 24 H3 channels and one time step per image.");
    if (kind === "video" && target === "h3_image") problem("kind", "H3 Image does not accept video references.");
    const vision = tensors.vision_key;
    const dimensions = vision?.shape ?? [];
    if (!vision) problem("vision_key", "No cached RGB pixels. A visual latent requires its matching VAE.");
    else if (!vision.valid || !floats.includes(vision.dtype) || dimensions.length !== 4 || dimensions[3] !== 3 ||
        !dimensions.every(count) || (kind === "image" && dimensions[0] !== 1)) problem("vision_key", "Expected floating-point RGB [frames, height, width, 3]. Images require one frame.");
    else if (dimensions[1] * dimensions[2] * 3 * bytes[vision.dtype] > limit) problem("vision_key", "This frame exceeds the browser preview limit of 96 MiB.", "Unsupported");
    else entry.vision = vision;
    if (kind === "video" && dimensions.length && (!Array.isArray(record.timestamps) || record.timestamps.length !== dimensions[0] ||
        record.timestamps.some((time, i) => !Number.isFinite(time) || (i && time < record.timestamps[i - 1])))) problem("timestamps", "Expected chronological finite timestamps for all cached frames.");
  }
}

function reader(buffer, dtype) {
  const view = new DataView(buffer);
  const scratch = new DataView(new ArrayBuffer(4));
  return index => {
    const offset = index * bytes[dtype];
    switch (dtype) {
      case "F32": return view.getFloat32(offset, true);
      case "F64": return view.getFloat64(offset, true);
      case "I16": return view.getInt16(offset, true) / 32768;
      case "BF16":
        scratch.setUint32(0, view.getUint16(offset, true) << 16, true);
        return scratch.getFloat32(0, true);
      case "F16": {
        const bits = view.getUint16(offset, true);
        const sign = bits & 0x8000 ? -1 : 1;
        const exponent = (bits >> 10) & 31;
        const fraction = bits & 1023;
        if (exponent === 31) return fraction ? NaN : sign * Infinity;
        return exponent ? sign * 2 ** (exponent - 15) * (1 + fraction / 1024) : sign * 2 ** -24 * fraction;
      }
      default: throw new Error("Unsupported media data type.");
    }
  };
}

export async function frame(pack, entry, index, maxSide) {
  const tensor = entry.vision;
  if (!tensor) throw new Error("Cached RGB preview unavailable. See Diagnostics for details.");
  const [n, h, w] = tensor.shape;
  if (!Number.isInteger(index) || index < 0 || index >= n) throw new Error("Invalid frame index.");
  const length = h * w * 3 * bytes[tensor.dtype];
  const start = pack.dataStart + tensor.start + index * length;
  const pixel = reader(await pack.file.slice(start, start + length).arrayBuffer(), tensor.dtype);
  let clipped = false;
  for (let j = 0; j < h * w * 3; j++) {
    const value = pixel(j);
    if (!Number.isFinite(value)) throw new Error("Cached frame contains non-finite RGB values.");
    if (value < 0 || value > 1) clipped = true;
  }
  const scale = Math.min(1, maxSide / Math.max(h, w));
  const width = Math.max(1, Math.round(w * scale));
  const height = Math.max(1, Math.round(h * scale));
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const row = Math.floor(y * h / height) * w;
    for (let x = 0; x < width; x++) {
      const source = (row + Math.floor(x * w / width)) * 3;
      const dest = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) rgba[dest + c] = pixel(source + c) * 255;
      rgba[dest + 3] = 255;
    }
  }
  return { rgba, width, height, clipped };
}

export async function audio(pack, entry) {
  const wave = entry.wave;
  const [, channels, frames] = wave.shape;
  const rate = entry.record.sample_rate;
  const sample = reader(await pack.file.slice(pack.dataStart + wave.start, pack.dataStart + wave.end).arrayBuffer(), wave.dtype);
  const size = frames * channels * 2;
  const output = new DataView(new ArrayBuffer(44 + size));
  for (const [start, text] of [[0, "RIFF"], [8, "WAVEfmt "], [36, "data"]]) {
    for (let i = 0; i < text.length; i++) output.setUint8(start + i, text.charCodeAt(i));
  }
  for (const [offset, value] of [[4, 36 + size], [16, 16], [24, rate], [28, rate * channels * 2], [40, size]]) output.setUint32(offset, value, true);
  for (const [offset, value] of [[20, 1], [22, channels], [32, channels * 2], [34, 16]]) output.setUint16(offset, value, true);
  let clipped = false;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++) {
      const value = sample(c * frames + i);
      if (!Number.isFinite(value)) throw new Error("Waveform contains non-finite samples.");
      if (value < -1 || value > 1) clipped = true;
      output.setInt16(44 + (i * channels + c) * 2, Math.max(-32768, Math.min(32767, Math.round(value * 32768))), true);
    }
  }
  return { blob: new Blob([output.buffer], { type: "audio/wav" }), clipped };
}
