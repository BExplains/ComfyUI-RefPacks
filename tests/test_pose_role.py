"""The pose role: still images of a body pose, kept apart from the people who take it."""
from pathlib import Path
import tempfile
import unittest
import test_refpacks as h

common = __import__(h.shared_package.__name__ + '.core', fromlist=['unused'])


class PoseRoleTests(unittest.TestCase):
    def test_pose_is_offered_and_takes_images_only(self):
        self.assertIn('pose', h.shared_package.nodes.BExplainsAddRefPack.INPUT_TYPES()['required']['role'][0])
        refs = common.add_pack(h.pack(name='tango', count=2), role='pose')
        self.assertEqual((refs['groups'][0]['role'], refs['groups'][0]['role_id']), ('pose', 1))
        for pack in (h.pack('video'), h.audio_pack()):
            with self.assertRaisesRegex(ValueError, 'must contain images'):
                common.add_pack(pack, role='pose')

    def test_pose_does_not_take_a_subject_id(self):
        refs = common.add_pack(h.pack(name='tango'), role='pose')
        refs = common.add_pack(h.pack(name='dancer'), refs, 'character')
        self.assertEqual(common.subject_numbers(refs), {1: 1})

    def test_pose_alias_is_reserved(self):
        for alias in ('Pose 1', 'pose 2', 'POSE N'):
            with self.assertRaisesRegex(ValueError, 'reserved'):
                common.add_pack(h.pack(), role='character', alias=alias)

    def test_pose_survives_save_load_and_merge(self):
        refs = common.add_pack(h.pack(name='tango'), role='pose', alias='Tango')
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'pose.references.safetensors'
            h.storage.save_references(refs, path)
            loaded = h.storage.load_references(path)
        self.assertEqual([(g['role'], g['role_id']) for g in loaded['groups']], [('pose', 1)])
        merged = common.merge_bundles([loaded, common.add_pack(h.pack(name='waltz'), role='pose')])
        self.assertEqual([(g['name'], g['role_id']) for g in merged['groups']], [('tango', 1), ('waltz', 2)])


if __name__ == '__main__':
    unittest.main()
