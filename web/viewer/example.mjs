function landscape(width, height, version) {
  const palettes = [[[14, 29, 39], [49, 147, 129], [190, 242, 209]], [[26, 29, 44], [107, 111, 165], [248, 190, 147]]];
  const [dark, mid, bright] = palettes[version];
  const rgb = new Float32Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const row = y / height;
      const col = x / width;
      const distance = Math.hypot((col - .55 + version * .11) * width / height, row - .36);
      const crest = .63 + .065 * Math.sin(9 * col) + .04 * Math.sin(17 * col + version);
      const blend = row < crest ? Math.max(0, .9 - distance * 1.55) : .45 - (row - crest) + .05 * Math.sin((row - crest) * 110);
      for (let c = 0; c < 3; c++) rgb[(y * width + x) * 3 + c] = (distance < .1 ? bright[c] : dark[c] + (mid[c] - dark[c]) * blend) / 255;
    }
  }
  return rgb;
}

export function example() {
  const tensors = {};
  const chunks = [];
  let offset = 0;
  function put(name, shape, data) {
    tensors[name] = { dtype: "F32", shape, data_offsets: [offset, offset + data.byteLength] };
    offset += data.byteLength;
    chunks.push(data);
    return name;
  }
  function image(index, label, width, height) {
    const key = "groups.0.entries." + index;
    return { kind: "image", label, latent_key: put(key + ".latent", [1, 24, 1, 2, 2], new Float32Array(96)),
      vision_key: put(key + ".vision", [1, height, width, 3], landscape(width, height, index)) };
  }
  const manifest = { format: "bexplains.references", version: 1, name: "Blue Hour", references: { target: "h3_video", groups: [
    { name: "Waterfront", role: "location", role_id: 1, target: "h3", tags: ["blue hour", "waterfront"],
      description: "Synthetic landscape references in two aspect ratios.", entries: [image(0, "Harbor wide", 224, 128), image(1, "Breakwater portrait", 128, 192)] },
    { name: "Ambience", role: "audio", role_id: 1, target: "h3_video", entries: [
      { kind: "audio", label: "Ambience latent", audio_latent_key: put("groups.1.entries.0.audio_latent", [1, 32, 2, 25], new Float32Array(1600)),
        duration_seconds: 1, source_sample_rate: 48000, vae_sample_rate: 32000, ref_audio_t: 25 },
    ] },
  ] } };
  const json = new TextEncoder().encode(JSON.stringify({ __metadata__: { bexplains_references: JSON.stringify(manifest) }, ...tensors }));
  const header = new Uint8Array(Math.ceil(json.length / 8) * 8);
  header.fill(32);
  header.set(json);
  const prefix = new DataView(new ArrayBuffer(8));
  prefix.setBigUint64(0, BigInt(header.length), true);
  return new File([prefix.buffer, header, ...chunks], "blue-hour.references.safetensors");
}
