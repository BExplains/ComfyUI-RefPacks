"""A default role and alias stored in a pack at creation, used by Add RefPack's 'from pack' role."""
from pathlib import Path
import tempfile
import unittest
import test_refpacks as h

common = __import__(h.shared_package.__name__ + '.core', fromlist=['unused'])
nodes = h.shared_package.nodes


class DefaultRoleTests(unittest.TestCase):
    def test_set_keep_and_clear(self):
        pack = common.set_defaults(h.pack(name='eve'), 'character', 'Eve')
        self.assertEqual((pack['default_role'], pack['default_alias']), ('character', 'Eve'))
        kept = common.set_defaults(pack)
        self.assertEqual((kept['default_role'], kept['default_alias']), ('character', 'Eve'))
        cleared = common.set_defaults(pack, '(none)', '(none)')
        self.assertNotIn('default_role', cleared)
        self.assertNotIn('default_alias', cleared)
        self.assertNotIn('default_role', h.pack())

    def test_bad_roles_and_aliases_are_rejected(self):
        for alias in ('<Eve>', 'Picture 2'):
            with self.assertRaisesRegex(ValueError, 'alias'):
                common.set_defaults(h.pack(), 'character', alias)
        broken = h.pack()
        broken['default_role'] = 'villain'
        with self.assertRaisesRegex(ValueError, 'Unknown default role'):
            common.validate_pack(broken)

    def test_add_uses_the_stored_role_and_alias_unless_overridden(self):
        pack = common.set_defaults(h.pack(name='eve'), 'character', 'Eve')
        group = common.add_pack(pack, role='from pack')['groups'][0]
        self.assertEqual((group['role'], group['alias']), ('character', 'Eve'))
        group = common.add_pack(pack, role='style', alias='Look')['groups'][0]
        self.assertEqual((group['role'], group['alias']), ('style', 'Look'))
        with self.assertRaisesRegex(ValueError, 'has no stored role'):
            common.add_pack(h.pack(name='adam'), role='from pack')

    def test_defaults_survive_save_and_load(self):
        pack = common.set_defaults(h.pack(name='frames'), 'keyframe', 'Frames')
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'frames.safetensors'
            h.storage.save_pack(pack, path)
            loaded = h.storage.load_pack(path)
        self.assertEqual((loaded['default_role'], loaded['default_alias']), ('keyframe', 'Frames'))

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
