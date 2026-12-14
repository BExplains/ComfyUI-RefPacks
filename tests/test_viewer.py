import gc
import importlib
import importlib.util
import io
import json
from pathlib import Path
import struct
import sys
import types
import unittest
from unittest.mock import patch

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from safetensors.torch import load
import torch

import test_refpacks as h
from bexplains_refpacks import viewer
from bexplains_refpacks.viewer_chain import chain_reference
from bexplains_refpacks.core import merge_bundles


class ViewerTests(unittest.TestCase):
    def test_virtual_container_is_lossless_and_lazy(self):
        pack = h.pack()
        pack['entries'][0]['vision'] = pack['entries'][0]['vision'].to(torch.bfloat16)
        snapshot = viewer.Snapshot(pack)
        data = snapshot.read(0, snapshot.size)
        decoded = load(data)
        self.assertTrue(torch.equal(decoded['references.0.vision'], pack['entries'][0]['vision']))
        header_length = struct.unpack('<Q', data[:8])[0]
        header = json.loads(data[8:header_length+8])
        manifest = json.loads(header['__metadata__']['bexplains_refpack'])
        self.assertEqual(manifest['entries'][0]['vision_key'], 'references.0.vision')
        # Metadata and previews remain readable even after the unused latent is released.
        del pack['entries'][0]['latent']
        gc.collect()
        self.assertEqual(snapshot.read(0, 8), data[:8])
        low, high = header['references.0.vision']['data_offsets']
        self.assertEqual(snapshot.read(low+header_length+8, high+header_length+8), data[low+header_length+8:high+header_length+8])
        with self.assertRaisesRegex(LookupError, 'released'):
            snapshot.read(0, snapshot.size)

    def test_node_wrapper_preserves_outputs_widgets_and_existing_ui(self):
        node = h.nodes.BExplainsInspectRefPacks()
        pack = h.pack()
        refs = h.core.add_pack(pack, role='reference')
        direct = node.inspect(refs)
        result = node.inspect(refs, refpacks_viewer_id='42')
        self.assertEqual(result['ui']['text'], direct['ui']['text'])
        self.assertIs(result['result'][0], refs)
        snapshot = viewer.get_snapshot(result['ui']['refpacks_viewer'][0]['token'])
        header = json.loads(snapshot.header[8:])
        manifest = json.loads(header['__metadata__']['bexplains_references'])
        self.assertEqual(manifest['references']['groups'][0]['role'], 'reference')
        schema = type(node).INPUT_TYPES()
        self.assertEqual(schema['hidden']['refpacks_viewer_id'], 'UNIQUE_ID')
        self.assertNotIn('refpacks_viewer_id', schema['optional'])
        # Direct Python calls retain their original tuple result.
        direct = h.nodes.BExplainsAddRefPack().add(pack, 'reference')
        wrapped = h.nodes.BExplainsAddRefPack().add(pack, 'reference', refpacks_viewer_id='43')
        self.assertIsInstance(direct, tuple)
        self.assertIs(wrapped['result'][0]['groups'][0]['entries'][0], pack['entries'][0])

    def test_snapshot_limits_and_expiration(self):
        pack = h.pack()
        snapshot = viewer.Snapshot(pack)
        for start, end in [(-1, 8), (0, snapshot.size+1), (8, 0)]:
            with self.assertRaises(ValueError):
                snapshot.read(start, end)
        with patch.object(viewer, 'SNAPSHOTS', viewer.OrderedDict()):
            first = viewer.remember(pack)
            for _ in range(128):
                viewer.remember(pack)
            self.assertEqual(len(viewer.SNAPSHOTS), 128)
            with self.assertRaises(LookupError):
                viewer.get_snapshot(first)

    def test_hidden_execution_context_does_not_change_loader_fingerprint(self):
        cls = h.nodes.BExplainsLoadRefPack
        self.assertEqual(cls.IS_CHANGED('missing.safetensors', True),
                         cls.IS_CHANGED('missing.safetensors', True, refpacks_viewer_id='42'))
        self.assertEqual(cls.IS_CHANGED('', False, refpacks_viewer_id='42'), 'disabled')

    def test_h3_preparation_exposes_unsaved_output(self):
        vae = types.SimpleNamespace(first_stage_model=type('MiniMaxH3VideoVAE', (), {})(),
                                    encode=lambda pixels: torch.zeros(1, 24, 1, 2, 2))
        result = h.nodes.BExplainsH3EncodeImages().encode(vae, torch.ones(1, 32, 32, 3),
                                                        'unsaved', refpacks_viewer_id='44')
        pack = result['result'][0]
        self.assertEqual(pack['name'], 'unsaved')
        snapshot = viewer.get_snapshot(result['ui']['refpacks_viewer'][0]['token'])
        decoded = load(snapshot.read(0, snapshot.size))
        self.assertTrue(torch.equal(decoded['references.0.vision'], pack['entries'][0]['vision']))

    def test_inspectors_expose_decoded_video_without_changing_references(self):
        refs = h.core.add_pack(h.pack('video'), role='video')
        cached = refs['groups'][0]['entries'][0]['vision'].clone()
        frames = torch.rand(1, 22, 32, 48, 3)
        vae = types.SimpleNamespace(decode=lambda latent: frames)
        for cls in (h.shared_package.nodes.BExplainsInspectReferences, h.nodes.BExplainsInspectRefPacks):
            result = cls().inspect(refs, vae=vae, refpacks_viewer_id='video')
            snapshot = viewer.get_snapshot(result['ui']['refpacks_viewer'][0]['token'])
            pixels, fps = snapshot.video_frames(1)
            self.assertIs(pixels, result['result'][cls.RETURN_TYPES.index('IMAGE')][0])
            self.assertEqual(tuple(pixels.shape), (22, 32, 48, 3))
            self.assertEqual(fps, 24)
            self.assertEqual(snapshot.video_info()[1]['frames'], 22)
            self.assertIs(result['result'][0], refs)
            self.assertTrue(torch.equal(refs['groups'][0]['entries'][0]['vision'], cached))
            stored = load(snapshot.read(0, snapshot.size))
            self.assertTrue(torch.equal(stored['groups.0.entries.0.vision'], cached))
        normal = h.nodes.BExplainsInspectRefPacks().inspect(refs, refpacks_viewer_id='cached')
        self.assertEqual(viewer.get_snapshot(normal['ui']['refpacks_viewer'][0]['token']).video_info(), {})

    def test_decoded_frames_are_not_retained_by_the_viewer(self):
        refs = h.core.add_pack(h.pack('video'), role='video')
        frames = torch.rand(6, 16, 32, 3)
        snapshot = viewer.Snapshot(refs, decoded_images=[frames])
        del frames
        gc.collect()
        with self.assertRaisesRegex(LookupError, 'released'):
            snapshot.video_frames(1)


class ViewerRoutesTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        fake = types.ModuleType('server')
        fake.PromptServer = types.SimpleNamespace(instance=types.SimpleNamespace(routes=web.RouteTableDef()))
        with patch.dict(sys.modules, server=fake):
            self.server_module = importlib.import_module('bexplains_refpacks.viewer_server')
        self.server_module.PromptServer = fake.PromptServer
        self.server_module.register_routes()
        app = web.Application()
        app.add_routes(fake.PromptServer.instance.routes)
        self.client = TestClient(TestServer(app))
        await self.client.start_server()

    async def asyncTearDown(self):
        await self.client.close()

    async def test_edit_saved_defaults(self):
        path = h.nodes.ROOT / 'saved-defaults.safetensors'
        self.addCleanup(path.unlink, missing_ok=True)
        result = h.shared_package.nodes.BExplainsSaveRefPack().save(h.pack(), 'saved-defaults', False)
        self.assertEqual(result['ui']['refpacks_saved'], [path.name])
        url = '/refpacks/inspect/defaults?filename=' + path.name
        data = await (await self.client.get(url)).json()
        edit = dict(field='alias', value='Mai', revision=data['revision'])
        self.assertEqual((await self.client.post(url, json=edit)).status, 200)
        self.assertEqual((await (await self.client.get(url)).json())['values'], {'alias': 'Mai'})
        self.assertEqual((await self.client.post(url, json=edit)).status, 400)
        self.assertEqual((await self.client.post('/refpacks/inspect/defaults?filename=../x.safetensors', json=edit)).status, 400)

    async def test_saved_file_ranges_snapshot_and_path_containment(self):
        pack = h.pack()
        destination = h.nodes.ROOT / 'viewer.safetensors'
        h.storage.save_pack(pack, destination)
        response = await self.client.get('/refpacks/inspect/info', params={'kind': 'asset', 'filename': destination.name})
        self.assertEqual(response.status, 200)
        self.assertEqual((await response.json())['size'], destination.stat().st_size)
        response = await self.client.get('/refpacks/inspect/read', params={'kind': 'asset', 'filename': destination.name, 'start': 0, 'end': 8})
        self.assertEqual(await response.read(), destination.read_bytes()[:8])
        for filename in ['../outside.safetensors', str(destination.resolve()), '../README.md']:
            response = await self.client.get('/refpacks/inspect/info', params={'kind': 'asset', 'filename': filename})
            self.assertEqual(response.status, 400, filename)
        token = viewer.remember(pack)
        response = await self.client.get('/refpacks/inspect/read', params={'token': token, 'start': 0, 'end': 8})
        self.assertEqual(await response.read(), viewer.get_snapshot(token).header[:8])
        response = await self.client.get('/refpacks/viewer/index.html')
        self.assertEqual(response.status, 200)
        self.assertIn("connect-src 'self'", await response.text())
        response = await self.client.get('/refpacks/brand/refpacks-icon-color.svg')
        self.assertEqual(response.status, 200)
        self.assertIn('viewBox="0 0 400 400"', await response.text())
        response = await self.client.get('/refpacks/brand/unknown.svg')
        self.assertEqual(response.status, 404)
        destination.unlink()

    async def test_connected_chain_preserves_grouping_without_loading_tensors(self):
        first, second = h.pack(name='Person'), h.pack(count=2, name='Clothes')
        paths = [h.nodes.ROOT / name for name in ('chain-person.safetensors', 'chain-clothes.safetensors')]
        h.storage.save_pack(first, paths[0])
        h.storage.save_pack(second, paths[1])
        recipe = {'op': 'add', 'role': 'outfit', 'alias': 'Clothes',
                  'pack': {'op': 'file', 'kind': 'asset', 'filename': paths[1].name},
                  'references': {'op': 'add', 'role': 'character', 'alias': 'Person',
                                 'pack': {'op': 'file', 'kind': 'asset', 'filename': paths[0].name}}}
        with patch.object(viewer.TensorRange, 'read', side_effect=AssertionError('Metadata inspection must not read tensor data')):
            response = await self.client.post('/refpacks/inspect/chain', json=recipe)
            self.assertEqual(response.status, 200, await response.text())
            payload = await response.json()
            self.assertEqual(payload['groups'], 2)
        snapshot = viewer.get_snapshot(payload['token'])
        decoded = load(snapshot.read(0, snapshot.size))
        self.assertTrue(torch.equal(decoded['groups.1.entries.1.vision'], second['entries'][1]['vision']))
        header = json.loads(snapshot.header[8:])
        groups = json.loads(header['__metadata__']['bexplains_references'])['references']['groups']
        self.assertEqual([group['name'] for group in groups], ['Person', 'Clothes'])
        self.assertEqual([group['alias'] for group in groups], ['Person', 'Clothes'])
        expected = h.core.add_pack(second, h.core.add_pack(first, role='character', alias='Person'), role='outfit', alias='Clothes')
        self.assertEqual([(g['role'], g['role_id'], g.get('subject_id')) for g in groups],
                         [(g['role'], g['role_id'], g.get('subject_id')) for g in expected['groups']])
        # Collision remapping uses the same allocator as runtime merging.
        single = {**recipe['references'], 'alias': ''}
        merged = chain_reference({'op': 'merge', 'bundles': [single, single]}, self.server_module.file_path)
        runtime = merge_bundles([h.core.add_pack(first, role='character', alias=''), h.core.add_pack(first, role='character', alias='')])
        self.assertEqual([(g['role_id'], g['subject_id']) for g in merged['groups']],
                         [(g['role_id'], g['subject_id']) for g in runtime['groups']])
        # A changed source cannot silently serve different pixels under old metadata.
        paths[1].write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError, 'changed'):
            snapshot.read(0, snapshot.size)
        for path in paths:
            path.unlink()

    async def test_megapixel_limit_follows_asset_resolution(self):
        pack = h.pack(count=2)
        pack['entries'][1]['vision'] = torch.rand(1, 64, 64, 3)
        destination = h.nodes.ROOT / 'megapixel-limit.safetensors'
        self.addCleanup(destination.unlink, missing_ok=True)
        h.storage.save_pack(pack, destination)
        response = await self.client.get('/refpacks/inspect/megapixels',
                                         params={'filename': destination.name})
        self.assertEqual(response.status, 200)
        self.assertAlmostEqual((await response.json())['megapixels'], 64 * 64 / 1_000_000)
        response = await self.client.get('/refpacks/inspect/megapixels',
                                         params={'filename': '../outside.safetensors'})
        self.assertEqual(response.status, 400)

    async def test_chain_rejects_path_escape_and_missing_execution(self):
        for recipe in [
            {'op': 'file', 'kind': 'asset', 'filename': '../outside.safetensors'},
            {'op': 'snapshot', 'token': 'missing'},
            {'op': 'unknown'},
        ]:
            response = await self.client.post('/refpacks/inspect/chain', json=recipe)
            self.assertEqual(response.status, 400)

    @unittest.skipUnless(importlib.util.find_spec('av'), 'PyAV is supplied by ComfyUI.')
    async def test_decoded_video_route_preserves_frames_rate_and_pixels(self):
        import av
        refs = h.core.add_pack(h.pack('video'), role='video')
        frames = torch.rand(6, 32, 48, 3)
        before = frames.clone()
        token = viewer.remember(refs, decoded_images=[frames])
        response = await self.client.get('/refpacks/inspect/info', params={'token': token})
        self.assertEqual((await response.json())['videos']['1']['frames'], 6)
        response = await self.client.get('/refpacks/inspect/video', params={'token': token, 'entry': 1})
        self.assertEqual(response.status, 200, await response.read())
        self.assertEqual(response.content_type, 'video/mp4')
        with av.open(io.BytesIO(await response.read())) as video:
            self.assertEqual(float(video.streams.video[0].average_rate), 24)
            decoded = list(video.decode(video=0))
            self.assertEqual(len(decoded), 6)
            self.assertEqual((decoded[0].width, decoded[0].height), (48, 32))
        self.assertTrue(torch.equal(frames, before))
        response = await self.client.get('/refpacks/inspect/video', params={'token': token, 'entry': 9})
        self.assertEqual(response.status, 400)


if __name__ == '__main__':
    unittest.main()
