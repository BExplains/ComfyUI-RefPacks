import copy
from pathlib import Path
import tempfile
import unittest
import test_refpacks as h
from test_reference_sets import common, nodes, assert_tree


class AliasTests(unittest.TestCase):
    def test_case_insensitive_aliases_and_numbered_tags(self):
        refs = self.cast()
        for filtering in (False, True):
            expected = h.core.select_references(refs, '<Mai> in <The Coffeeshop> follows <Charleston>', filtering)
            for prompt in ('<mai> in <the coffeeshop> follows <charleston>', '<MAI> in <THE COFFEESHOP> follows <CHARLESTON>'):
                actual = h.core.select_references(refs, prompt, filtering)
                self.assertEqual(actual[1], expected[1])
                self.assertEqual([g['name'] for g in actual[0]['groups']], [g['name'] for g in expected[0]['groups']])
        selected, prompt, _ = h.core.select_references(refs, '<picture 2> in <LOCATION 1>', True)
        self.assertEqual(prompt, '<Picture 1> in <Location 1>')
        self.assertEqual(len(selected['groups']), 2)
        self.assertEqual(refs['groups'][0]['alias'], 'Mai')

    def cast(self):
        refs = common.add_pack(h.pack(name='Mai'), role='character', alias='Mai')
        refs = common.add_pack(h.pack(name='B'), refs, 'character', alias='B')
        refs = common.add_pack(h.pack(name='Cafe'), refs, 'location', alias='The Coffeeshop')
        return common.add_pack(h.pack('video', name='Dance'), refs, 'motion', alias='Charleston')

    def test_aliases_compile_and_filter_before_image_compatibility(self):
        refs = self.cast()
        before = copy.deepcopy(refs)
        selected, prompt, report = h.core.select_references(refs, '<B> in <The Coffeeshop>', True)
        self.assertEqual([g['name'] for g in selected['groups']], ['B', 'Cafe'])
        compiled, blocks, items, _ = h.core.assemble(selected, prompt, 'h3_image')
        self.assertIn('<Subject 2>', compiled)
        self.assertIn('<Picture 1>', compiled)
        self.assertEqual(len(blocks), 2)
        self.assertNotIn('Mai', compiled)
        self.assertIn('Excluded: <Charleston>', report)
        assert_tree(self, refs, before)

    def test_aliases_and_numeric_slots_remap_simultaneously(self):
        refs = self.cast()
        selected, prompt, _ = h.core.select_references(refs, '<Picture 2> in <The Coffeeshop>', True)
        self.assertEqual(prompt, '<Picture 1> in <Location 1>')
        self.assertEqual(len(selected['groups']), 2)
        compiled = h.core.assemble(refs, '<Mai> follows <Charleston>', 'h3_video')[0]
        self.assertIn('<Video 1>', compiled)
        self.assertNotIn('<Mai>', compiled)

    def test_aliases_ephemeral_and_merge_duplicates_rejected(self):
        refs = self.cast()
        with tempfile.TemporaryDirectory() as d:
            path = Path(d)/'cast.references.safetensors'
            h.storage.save_references(refs, path)
            loaded = h.storage.load_references(path)
        self.assertTrue(all('alias' not in g for g in loaded['groups']))
        self.assertEqual(refs['groups'][0]['alias'], 'Mai')
        with self.assertRaisesRegex(ValueError, 'Duplicate reference alias'):
            common.merge_bundles([refs, refs])
        for alias in ('Mai', 'mai', '<Bad>', 'Subject 1'):
            with self.assertRaises(ValueError):
                common.add_pack(h.pack(), refs, alias=alias)
        result = nodes.BExplainsAddRefPack().add(h.pack(), 'subject', alias='New Person')[0]
        self.assertEqual(result['groups'][0]['alias'], 'New Person')
        merged = common.merge_bundles([refs, result])
        self.assertEqual(merged['groups'][-1]['alias'], 'New Person')
        selected, prompt, _ = h.core.select_references(merged, '<New Person> smiles', True)
        self.assertEqual(len(selected['groups']), 1)
        self.assertIn(f"<Subject {merged['groups'][-1]['subject_id']}>", prompt)

    def test_empty_selection_outfit_policy_and_unknown_tags(self):
        refs = common.add_pack(h.pack(), role='character', alias='Mai')
        refs = common.add_pack(h.pack(), refs, 'outfit', alias='Dress')
        selected, prompt, _ = h.core.select_references(refs, '<Mai> smiles', True)
        self.assertEqual(len(selected['groups']), 1)
        self.assertNotIn('wearing', h.core.assemble(selected,prompt,'h3_image')[0])
        selected, prompt, _ = h.core.select_references(refs, 'An empty stage', True)
        self.assertEqual(h.core.assemble(selected,prompt,'h3_image')[1], [])
        with self.assertRaisesRegex(ValueError, 'missing <Mia>'):
            h.core.select_references(refs, '<Mia> smiles', True)
        with self.assertRaisesRegex(ValueError, 'raw structured'):
            h.core.select_references(refs, 'subject_definitions:\nMai\nsummary:\nMai smiles', True)

    def test_encoder_filters_payload_and_inspector_agrees(self):
        refs = self.cast()
        clip = h.RecordingClip()
        result = h.nodes.BExplainsH3RefPackConditioning().compile(
            h.FakeModel(True),clip,refs,'<Mai> smiles','',64,64,1,False,
            log_performance=False,use_only_referenced=True)
        self.assertEqual(len(result[1][0][1]['minimax_refs']), 1)
        self.assertIn('Excluded: <B>', result[4])
        inspected = h.nodes.BExplainsInspectRefPacks().inspect(refs,prompt='<Mai> smiles',prompt_format='H3 Image',use_only_referenced=True)['result']
        self.assertEqual(len(inspected[0]['groups']), 1)
        self.assertEqual(len(inspected[3]), 1)
        self.assertIn('<Mai>', inspected[1])
        empty = h.nodes.BExplainsH3RefPackConditioning().compile(
            h.FakeModel(True),h.RecordingClip(),refs,'An empty stage','',64,64,1,False,
            log_performance=False,use_only_referenced=True)
        self.assertEqual(empty[1][0][1]['minimax_refs'], [])
        schema = h.nodes.BExplainsRefPackToH3.INPUT_TYPES()
        self.assertTrue(schema['optional']['use_only_referenced'][1]['default'])
