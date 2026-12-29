# SPDX-License-Identifier: MIT
"""The packaged entry must match the no-surface configuration in ResourcePluginInstallTests."""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
INTEGRATION = ROOT / "desktop" / "native" / "ModelPlanAppIntegration" / "Sources"


class ResourcePluginOptInTests(unittest.TestCase):
    def test_the_installed_app_uses_the_default_without_a_resource_surface(self):
        app = (INTEGRATION / "ModelPlanCommunityApp" / "CommunityApp.swift").read_text(encoding="utf-8")
        call = re.search(r"EngineRowsEntry\.make\((.*?)\)\s*\n\s*NSApplication\.shared\.delegate", app, re.S)
        self.assertIsNotNone(call, "CommunityApp makes the app through EngineRowsEntry.make")
        self.assertNotRegex(call.group(1), r"installsResourcePlugin\s*:")

    def test_the_default_leaves_it_out(self):
        for name in ("EngineRowsEntry.swift", "CommunityCockpitApplicationFactory.swift"):
            text = (INTEGRATION / "ModelPlanAppIntegration" / name).read_text(encoding="utf-8")
            self.assertIn("installsResourcePlugin: Bool = false", text, name)


if __name__ == "__main__":
    unittest.main()
