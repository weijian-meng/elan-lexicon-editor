import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "encode_xml_newlines.py"


class NewlineTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "lexicon file.xml"
        self.backup = self.path.with_suffix(".xml.bak")

    def run_script(self, *options, success=True):
        result = subprocess.run([sys.executable, SCRIPT, self.path, *options], capture_output=True)
        self.assertEqual(result.returncode == 0, success, result.stderr)
        return result.stdout

    def test_targeted_preview_backup_round_trip_and_repeat(self):
        original = (
            '\ufeff<lexicon>\r\n  <!-- <text>a\nb</text> -->\r\n'
            '  <example><text lang="ne">पहिलो\r\n\n  next &amp; &#10; &amp;#10;</text>'
            '<translation>one\rtwo</translation></example>\r\n'
            '  <text><![CDATA[a\nb]]></text>\r\n</lexicon>'
        ).encode()
        self.path.write_bytes(original)
        self.assertIn(b"Found 2 newline(s) in 1 element", self.run_script())
        self.assertEqual(self.path.read_bytes(), original)
        self.assertFalse(self.backup.exists())
        self.run_script("--apply")
        expected = original.replace(b"\r\n\n  next", b"&#10;&#10;  next")
        self.assertEqual(self.path.read_bytes(), expected)
        self.assertEqual(self.backup.read_bytes(), original)
        self.assertEqual(ET.tostring(ET.fromstring(original)), ET.tostring(ET.fromstring(expected)))
        self.run_script("--apply")
        self.assertEqual(self.path.read_bytes(), expected)
        self.run_script("--all-fields", "--apply", success=False)
        self.assertEqual(self.backup.read_bytes(), original)
        self.backup.unlink()
        self.run_script("--all-fields", "--apply")
        self.assertEqual(self.path.read_bytes(), expected.replace(b"one\rtwo", b"one&#10;two"))

    def test_invalid_xml_is_never_overwritten(self):
        original = b"<lexicon><text>a\nb</text>"
        self.path.write_bytes(original)
        self.run_script("--apply", success=False)
        self.assertEqual(self.path.read_bytes(), original)
        self.assertFalse(self.backup.exists())


if __name__ == "__main__":
    unittest.main()
