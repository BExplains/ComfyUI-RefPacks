"""Per-image labels: one short text per pack entry, kept through save, load, add and merge."""
from pathlib import Path
import tempfile
import unittest
import test_refpacks as h

common = __import__(h.shared_package.__name__ + '.core', fromlist=['unused'])


class ImageLabelTests(unittest.TestCase):
    def test_labels_follow_entry_order_and_leave_the_input_alone(self):
        original = h.pack(name='eve', count=3)
        labelled = common.set_labels(original, 'front view\n\n  left hand  \n')
        self.assertEqual([e.get('label') for e in labelled['entries']], ['front view', None, 'left hand'])
        self.assertTrue(all('label' not in e for e in original['entries']))

    def test_fewer_lines_keep_later_labels_and_an_empty_line_clears_one(self):
        labelled = common.set_labels(h.pack(count=3), 'a\nb\nc')
        relabelled = common.set_labels(labelled, '\nB')
        self.assertEqual([e.get('label') for e in relabelled['entries']], [None, 'B', 'c'])

    def test_too_many_or_invalid_labels_are_rejected(self):
        with self.assertRaisesRegex(ValueError, '3 labels for 2 reference'):
            common.set_labels(h.pack(count=2), 'a\nb\nc')
        for bad in ('<Picture 1>', 'x' * 81):
            with self.assertRaisesRegex(ValueError, 'Invalid reference label'):
                common.set_labels(h.pack(), bad)
        broken = h.pack()
        broken['entries'][0]['label'] = 'two\nlines'
        with self.assertRaisesRegex(ValueError, 'Invalid reference label'):
            common.validate_pack(broken)

    def test_labels_survive_pack_and_bundle_files_and_merge(self):
        labelled = common.set_labels(h.pack(name='eve', count=2), 'portrait\nearrings')
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'eve.safetensors'
            h.storage.save_pack(labelled, path)
            loaded = h.storage.load_pack(path)
            refs = common.add_pack(loaded, role='character', alias='Eve')
            bundle = Path(directory) / 'scene.references.safetensors'
            h.storage.save_references(refs, bundle)
            restored = h.storage.load_references(bundle)
        self.assertEqual([e.get('label') for e in loaded['entries']], ['portrait', 'earrings'])
        merged = common.merge_bundles([restored, common.add_pack(h.pack(name='adam'), role='character')])
        self.assertEqual([e.get('label') for g in merged['groups'] for e in g['entries']], ['portrait', 'earrings', None])

    def test_label_node_reports_and_inspector_shows_labels(self):
        node = h.shared_package.nodes.BExplainsLabelRefPack()
        out = node.label(h.pack(count=2), 'face\n')
        self.assertEqual(out['ui']['text'][0].splitlines()[1:], ['1. image: face', '2. image: (no label)'])
        self.assertIn('BExplainsLabelRefPack', h.shared_package.nodes.NODE_CLASS_MAPPINGS)
        refs = common.add_pack(out['result'][0], role='character')
        report = h.shared_package.nodes.BExplainsInspectReferences().inspect(refs)['result'][1]
        self.assertIn('| label: face', report)


if __name__ == '__main__':
    unittest.main()
