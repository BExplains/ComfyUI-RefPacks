"""The keyframe role: still images that are concrete frames of the clip, positioned by their labels."""
import unittest
import test_refpacks as h

common = __import__(h.shared_package.__name__ + '.core', fromlist=['unused'])


class KeyframeRoleTests(unittest.TestCase):
    def test_keyframe_is_offered_and_takes_images_only(self):
        self.assertIn('keyframe', h.shared_package.nodes.BExplainsAddRefPack.INPUT_TYPES()['required']['role'][0])
        refs = common.add_pack(h.pack(name='start'), role='keyframe')
        self.assertEqual((refs['groups'][0]['role'], refs['groups'][0]['role_id']), ('keyframe', 1))
        for pack in (h.pack('video'), h.audio_pack()):
            with self.assertRaisesRegex(ValueError, 'must contain images'):
                common.add_pack(pack, role='keyframe')

    def test_keyframe_takes_no_subject_id_and_its_alias_is_reserved(self):
        refs = common.add_pack(h.pack(name='start'), role='keyframe')
        refs = common.add_pack(h.pack(name='eve'), refs, 'character')
        self.assertEqual(common.subject_numbers(refs), {1: 1})
        with self.assertRaisesRegex(ValueError, 'reserved'):
            common.add_pack(h.pack(), role='character', alias='Keyframe 2')

    def test_positions_are_ordinary_labels(self):
        pack = h.pack(name='frames', count=2)
        for entry, label in zip(pack['entries'], ('first of shot 1: she waits by the door', 'last of shot 2')):
            entry['label'] = label
        refs = common.add_pack(pack, role='keyframe', alias='Frames')
        self.assertEqual([e['label'] for e in refs['groups'][0]['entries']],
                         ['first of shot 1: she waits by the door', 'last of shot 2'])


if __name__ == '__main__':
    unittest.main()
