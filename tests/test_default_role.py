"""Saved defaults must leave explicit workflow choices and tensor bytes intact."""
from pathlib import Path
import struct
import tempfile
import unittest

import test_refpacks as h
from bexplains_refpacks.defaults import defaults


class DefaultTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "asset.safetensors"
        pack = h.pack()
        pack["custom_metadata"] = {"studio.info": {"id": 42}}
        h.storage.save_pack(pack, self.path)

    def edit(self, field, value):
        defaults(self.path, dict(field=field, value=value, revision=defaults(self.path)["revision"]))

    def payload(self):
        data = self.path.read_bytes()
        return data[8 + struct.unpack("<Q", data[:8])[0]:]

    def test_roundtrip(self):
        before = self.payload()
        self.assertEqual(defaults(self.path)["values"], {})
        self.edit("alias", "Mai")
        self.edit("role", "character")
        self.assertEqual(defaults(self.path)["values"], {"role": "character", "alias": "Mai"})
        pack = h.storage.load_pack(self.path)
        self.assertEqual(pack["custom_metadata"]["studio.info"], {"id": 42})
        group = h.shared_package.nodes.BExplainsAddRefPack().add(pack, "style", alias="")[0]["groups"][0]
        self.assertEqual(group["role"], "style")
        self.assertFalse(group.get("alias"))
        self.edit("alias", "")
        self.assertEqual(defaults(self.path)["values"], {"role": "character"})
        self.assertEqual(self.payload(), before)

    def test_invalid_and_stale_edits(self):
        initial = defaults(self.path)["revision"]
        self.edit("role", "item")
        content = self.path.read_bytes()
        for field, value in [("role", "audio"), ("alias", "Picture 1"), ("alias", "cutoff")]:
            with self.assertRaises(ValueError):
                self.edit(field, value)
        with self.assertRaises(ValueError):
            defaults(self.path, dict(field="alias", value="Late", revision=initial))
        self.assertEqual(self.path.read_bytes(), content)

    def test_overwrite_keeps_viewer_defaults_and_respects_cleared_values(self):
        self.edit("alias", "Mai")
        self.edit("role", "character")
        replacement = h.pack(count=3)
        h.storage.save_pack(replacement, self.path, overwrite=True)
        self.assertEqual(defaults(self.path)["values"], {"alias": "Mai", "role": "character"})
        self.assertEqual(len(h.storage.load_pack(self.path)["entries"]), 3)
        self.assertNotIn("custom_metadata", replacement)
        self.edit("alias", "")
        h.storage.save_pack(replacement, self.path, overwrite=True)
        self.assertEqual(defaults(self.path)["values"], {"role": "character"})

    def test_overwrite_respects_incoming_metadata_and_media_kind(self):
        self.edit("alias", "Mai")
        self.edit("role", "character")
        replacement = h.pack("video")
        replacement["custom_metadata"] = {"refpacks.default_alias": "Walk", "studio.id": 7}
        h.storage.save_pack(replacement, self.path, overwrite=True)
        self.assertEqual(defaults(self.path)["values"], {"alias": "Walk"})
        self.assertEqual(h.storage.load_pack(self.path)["custom_metadata"], replacement["custom_metadata"])
