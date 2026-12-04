"""Official H3 control tokens are not reference aliases."""
import copy
import unittest
import test_refpacks as h
from test_reference_sets import common, nodes


class ControlTagTests(unittest.TestCase):
    def references(self):
        refs = common.add_pack(h.pack(name='Unused'), role='character', alias='Unused')
        return common.add_pack(h.pack(name='Mai'), refs, 'character', alias='Mai')

    def test_control_tags_preserved_with_aliases_and_filtering(self):
        for controls in ('<d>Hello</d><scenetrans><cutoff>', '<D>Hello</D><SCENETRANS><CUTOFF>'):
            for filtering in (False, True):
                for task in ('h3_image', 'h3_video'):
                    with self.subTest(controls=controls, filtering=filtering, task=task):
                        refs = self.references()
                        selected, resolved, _ = h.core.select_references(refs, '<Mai> says ' + controls, filtering)
                        self.assertEqual(resolved, '<Subject 2> says ' + controls)
                        self.assertEqual(len(selected['groups']), 1 if filtering else 2)
                        compiled = h.core.assemble(selected, resolved, task)[0]
                        self.assertIn('<Subject 2> says ' + controls, compiled)

    def test_control_tags_alone_do_not_select_groups(self):
        prompt = '<d>Hello</d><scenetrans><cutoff>'
        selected, resolved, _ = h.core.select_references(self.references(), prompt, True)
        self.assertEqual(selected['groups'], [])
        self.assertEqual(resolved, prompt)
        self.assertIn(prompt, h.core.assemble(selected, resolved, 'h3_video')[0])

    def test_unknown_tags_still_fail(self):
        for tag in ('<scene>', '<scenetransition>', '<cutoff2>', '<missing>'):
            with self.subTest(tag=tag), self.assertRaisesRegex(ValueError, 'missing'):
                h.core.select_references(self.references(), '<d>Hello</d>' + tag, True)

    def test_reserved_names_rejected_by_add_and_encoder(self):
        for name in ('d', '/d', 'scenetrans', 'cutoff'):
            for alias in (name, name.upper(), f'<{name}>', f' {name} '):
                with self.subTest(alias=alias):
                    with self.assertRaisesRegex(ValueError, 'reserved reference alias'):
                        nodes.BExplainsAddRefPack().add(h.pack(), 'character', alias=alias)
                    refs = copy.deepcopy(self.references())
                    refs['groups'][0]['alias'] = alias
                    with self.assertRaisesRegex(ValueError, 'reserved reference alias'):
                        h.nodes.BExplainsH3RefPackConditioning().compile(
                            h.FakeModel(True), h.RecordingClip(), refs, '<Mai> smiles', '',
                            64, 64, 1, False, log_performance=False, use_only_referenced=True)

    def test_encoder_and_inspector_preserve_control_tags(self):
        prompt = '<Mai> says <d>Hello</d><scenetrans><cutoff>'
        refs = self.references()
        result = h.nodes.BExplainsH3RefPackConditioning().compile(
            h.FakeModel(True), h.RecordingClip(), refs, prompt, '', 64, 64, 1, False,
            log_performance=False, use_only_referenced=True)
        self.assertEqual(len(result[1][0][1]['minimax_refs']), 1)
        inspected = h.nodes.BExplainsInspectRefPacks().inspect(
            refs, prompt=prompt, prompt_format='H3 Image', use_only_referenced=True)['result']
        self.assertEqual(len(inspected[0]['groups']), 1)
        self.assertIn('<d>Hello</d><scenetrans><cutoff>', inspected[2])
