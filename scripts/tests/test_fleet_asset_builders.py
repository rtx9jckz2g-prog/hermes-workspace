from __future__ import annotations

import sys
import unittest
from hashlib import sha256
from pathlib import Path
from types import ModuleType

from PIL import Image, ImageSequence

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
asset_extractor = ModuleType('extract_game_assets')
for helper in (
    'detect_components',
    'merge_components',
    'padded_crop',
    'remove_embedded_background',
    'validate_asset',
):
    setattr(asset_extractor, helper, lambda *args, **kwargs: None)
sys.modules.setdefault('extract_game_assets', asset_extractor)

import scripts.build_chatgpt_fleet_scene as scene
import scripts.build_company_worker_sprites as company
import scripts.build_reserve_character_pool as reserve


class FleetAssetBuilderLayoutTests(unittest.TestCase):
    def test_company_sources_and_qa_stay_outside_public_runtime_assets(self) -> None:
        self.assertEqual(
            company.SOURCE,
            company.ROOT / "assets/fleet-source/chatgpt-art/source",
        )
        self.assertEqual(
            company.STYLE_REFERENCE,
            company.ROOT / "assets/fleet-source/references/user-approved-ai-office-ops.jpg",
        )
        self.assertEqual(company.QA_OUT, company.ROOT / "assets/fleet-source/company-qa")
        self.assertEqual(company.OUT, company.ROOT / "public/assets/fleet/company")

    def test_scene_rebuild_reads_archived_sources_and_writes_only_runtime_output(self) -> None:
        self.assertEqual(
            scene.SOURCE,
            scene.ROOT / "assets/fleet-source/chatgpt-art/source/office-master-r1.png",
        )
        self.assertEqual(
            scene.REFERENCE,
            scene.ROOT / "assets/fleet-source/references/user-approved-ai-office-ops.jpg",
        )
        self.assertEqual(
            scene.OUTPUT,
            scene.ROOT / "public/assets/fleet/chatgpt-art/fleet-office-chatgpt-bg.png",
        )

    def test_reserve_rebuild_publishes_only_runtime_poses(self) -> None:
        self.assertEqual(
            reserve.SOURCE,
            reserve.ROOT / "assets/fleet-source/chatgpt-art/source",
        )
        self.assertEqual(
            reserve.output_path("mini", "atlas", "idle"),
            reserve.ROOT / "public/assets/fleet/reserve/mini/atlas/idle.png",
        )
        self.assertEqual(
            reserve.output_path("mini", "atlas", "right"),
            reserve.ROOT / "public/assets/fleet/reserve/mini/atlas/right.png",
        )
        self.assertEqual(
            reserve.output_path("mini", "atlas", "front"),
            reserve.ROOT / "assets/fleet-source/reserve/mini/atlas/front.png",
        )

    def test_company_walk_qa_is_uniform_four_pose_ping_pong(self) -> None:
        path = company.QA_OUT / "company-worker-walk-qa.gif"
        with Image.open(path) as animation:
            frames = [frame.convert("RGBA").copy() for frame in ImageSequence.Iterator(animation)]
            durations = [
                frame.info.get("duration")
                for frame in ImageSequence.Iterator(animation)
            ]

        fingerprints = [sha256(frame.tobytes()).hexdigest() for frame in frames]
        self.assertEqual(len(frames), 4)
        self.assertEqual(durations, [120, 120, 120, 120])
        self.assertEqual(fingerprints[1], fingerprints[3])
        self.assertNotEqual(fingerprints[0], fingerprints[1])
        self.assertNotEqual(fingerprints[1], fingerprints[2])
        self.assertNotEqual(fingerprints[0], fingerprints[3])


if __name__ == "__main__":
    unittest.main()
