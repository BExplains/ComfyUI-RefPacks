"""A default role and alias stored in a pack at creation, used by Add RefPack's 'from pack' role.

They are key/value metadata under the official refpacks.* namespace, stored in the safetensors header.
"""
import json
from pathlib import Path
import struct
import tempfile
import unittest
import test_refpacks as h

common = __import__(h.shared_package.__name__ + '.core', fromlist=['unused'])
nodes = h.shared_package.nodes


class DefaultRoleTests(unittest.TestCase):
    def test_set_keep_and_clear(self):
        pack = common.set_defaults(h.pack(name='eve'), 'character', 'Eve')
        self.assertEqual(pack['metadata'], {'refpacks.default_role': 'character', 'refpacks.default_alias': 'Eve'})
        kept = common.set_defaults(pack)
        self.assertEqual(kept['metadata'], pack['metadata'])
        cleared = common.set_defaults(pack, '(none)', '(none)')
        self.assertNotIn('metadata', cleared)
        self.assertNotIn('metadata', h.pack())
        other = dict(pack, metadata={**pack['metadata'], 'mypizzajoint.crust': 'thin'})
        self.assertEqual(common.set_defaults(other, '(none)')['metadata'], {'refpacks.default_alias': 'Eve', 'mypizzajoint.crust': 'thin'})

    def test_bad_roles_and_aliases_are_rejected(self):
        for alias in ('<Eve>', 'Picture 2'):
            with self.assertRaisesRegex(ValueError, 'alias'):
                common.set_defaults(h.pack(), 'character', alias)
        broken = dict(h.pack(), metadata={'refpacks.default_role': 'villain'})
        with self.assertRaisesRegex(ValueError, 'Unknown default role'):
            common.validate_pack(broken)
        for metadata in ({'x': 1}, {'bexplains_refpack': '{}'}, ['refpacks.default_role']):
            with self.assertRaisesRegex(ValueError, 'metadata'):
                common.validate_pack(dict(h.pack(), metadata=metadata))

    def test_add_uses_the_stored_role_and_alias_unless_overridden(self):
        pack = common.set_defaults(h.pack(name='eve'), 'character', 'Eve')
        group = common.add_pack(pack, role='from pack')['groups'][0]
        self.assertEqual((group['role'], group['alias']), ('character', 'Eve'))
        group = common.add_pack(pack, role='style', alias='Look')['groups'][0]
        self.assertEqual((group['role'], group['alias']), ('style', 'Look'))
        with self.assertRaisesRegex(ValueError, 'has no stored role'):
            common.add_pack(h.pack(name='adam'), role='from pack')

    def test_defaults_are_header_entries_beside_the_manifest(self):
        pack = common.set_defaults(h.pack(name='frames'), 'keyframe', 'Frames')
        pack['metadata']['mypizzajoint.crust'] = 'thin'
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'frames.safetensors'
            h.storage.save_pack(pack, path)
            data = path.read_bytes()
            loaded = h.storage.load_pack(path)
        header = json.loads(data[8:8 + struct.unpack('<Q', data[:8])[0]])['__metadata__']
        self.assertEqual({k: v for k, v in header.items() if k != 'bexplains_refpack'},
                         {'refpacks.default_role': 'keyframe', 'refpacks.default_alias': 'Frames', 'mypizzajoint.crust': 'thin'})
        manifest = json.loads(header['bexplains_refpack'])
        self.assertFalse({'metadata', 'default_role', 'default_alias'} & set(manifest))
        self.assertEqual(loaded['metadata'], pack['metadata'])
        self.assertEqual(common.add_pack(loaded, role='from pack')['groups'][0]['alias'], 'Frames')

    def test_packs_from_the_first_version_are_read_and_saved_under_the_new_keys(self):
        old = dict(h.pack(name='eve'), default_role='character', default_alias='Eve')
        group = common.add_pack(old, role='from pack')['groups'][0]
        self.assertEqual((group['role'], group['alias']), ('character', 'Eve'))
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'eve.safetensors'
            h.storage.save_pack(old, path)
            data = path.read_bytes()
            loaded = h.storage.load_pack(path)
        header = json.loads(data[8:8 + struct.unpack('<Q', data[:8])[0]])['__metadata__']
        self.assertEqual(header['refpacks.default_role'], 'character')
        self.assertNotIn('default_role', json.loads(header['bexplains_refpack']))
        self.assertEqual(loaded['metadata'], {'refpacks.default_role': 'character', 'refpacks.default_alias': 'Eve'})
        self.assertNotIn('default_role', loaded)

    def test_nodes(self):
        add_role = nodes.BExplainsAddRefPack.INPUT_TYPES()['required']['role']
        self.assertEqual((add_role[0][0], add_role[1]['default']), ('from pack', 'from pack'))
        label_inputs = nodes.BExplainsLabelRefPack.INPUT_TYPES()
        self.assertEqual(list(label_inputs['required']), ['refpack', 'labels'])
        self.assertEqual(label_inputs['optional']['role'][0][:3], ['(unchanged)', '(none)', 'subject'])
        out = nodes.BExplainsLabelRefPack().label(h.pack(name='eve', count=2), 'portrait', role='character', alias='Eve')
        self.assertEqual(out['ui']['text'][0], 'Default role: character | alias: <Eve>\n1. image: portrait\n2. image: (no label)')
        refs = nodes.BExplainsAddRefPack().add(out['result'][0], 'from pack')[0]
        self.assertEqual((refs['groups'][0]['role'], refs['groups'][0]['alias']), ('character', 'Eve'))
        self.assertEqual(nodes.BExplainsLabelRefPack().label(h.pack(), '')['ui']['text'][0].splitlines()[0],
                         'Default role: (none) | alias: (none)')


if __name__ == '__main__':
    unittest.main()
