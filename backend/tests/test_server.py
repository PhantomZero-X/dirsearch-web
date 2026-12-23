import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import server  # noqa: E402


def valid(**overrides):
    data = {"target": "https://example.com", "authorized": True, "extensions": ["php"]}
    data.update(overrides)
    return server.validate_scan_request(data)


class ValidationTests(unittest.TestCase):
    def test_requires_authorization(self):
        with self.assertRaises(server.ValidationError):
            server.validate_scan_request({"target": "https://example.com"})

    def test_adds_https_and_caps(self):
        config = valid(target="example.com", threads=999, maxRate=9999, depth=99)
        self.assertEqual(config["target"], "https://example.com")
        self.assertEqual(config["threads"], 50)
        self.assertEqual(config["maxRate"], 200)
        self.assertEqual(config["depth"], 5)

    def test_blocks_metadata_and_credentials(self):
        for target in (
            "http://169.254.169.254/latest/meta-data/",
            "http://metadata.google.internal/",
            "https://user:pass@example.com",
            "ftp://example.com",
        ):
            with self.assertRaises(server.ValidationError, msg=target):
                valid(target=target)

    def test_allows_localhost_lab_target(self):
        config = valid(target="http://127.0.0.1:9000")
        self.assertEqual(config["host"], "127.0.0.1")

    def test_rejects_bad_extensions_and_status(self):
        with self.assertRaises(server.ValidationError):
            valid(extensions=["php; rm -rf /"])
        with self.assertRaises(server.ValidationError):
            valid(includeStatus="999")

    def test_wordlist_entries_validated_and_deduped(self):
        config = valid(wordlistText="admin\nadmin\n/login\n")
        self.assertEqual(config["wordlistEntries"], ["admin", "login"])
        with self.assertRaises(server.ValidationError):
            valid(wordlistText="bad entry with spaces")


class ArgvTests(unittest.TestCase):
    def test_build_argv_no_shell(self):
        config = valid(recursive=True, depth=3, excludeStatus="404", maxRate=50)
        argv = server.build_argv(["dirsearch"], config, Path("/tmp/wl.txt"), Path("/tmp/report.json"))
        self.assertEqual(argv[0], "dirsearch")
        self.assertIn("-u", argv)
        self.assertIn("https://example.com", argv)
        self.assertIn("--max-recursion-depth=3", argv)
        self.assertIn("/tmp/wl.txt", argv)
        self.assertNotIn(";", " ".join(argv))

    def test_build_argv_categories(self):
        config = valid(wordlistCategories="common,web")
        argv = server.build_argv(["dirsearch"], config, None, Path("/tmp/report.json"))
        self.assertIn("--wordlist-categories=common,web", argv)


class ParseTests(unittest.TestCase):
    def test_parse_finding_line(self):
        finding = server.parse_finding_line("[12:03:01] 200 - 1KB - https://example.com/admin/")
        self.assertEqual(finding["status"], 200)
        self.assertEqual(finding["path"], "/admin/")
        self.assertEqual(finding["size"], 1024)
        self.assertEqual(finding["priority"], "medium")

    def test_parse_redirect_and_high_priority(self):
        finding = server.parse_finding_line("403 - 512B - /.env")
        self.assertEqual(finding["priority"], "high")
        redirect = server.parse_finding_line("[12:03:02] 301 - 123B - /login -> https://example.com/login/")
        self.assertEqual(redirect["redirect"], "https://example.com/login/")

    def test_parse_ignores_noise(self):
        self.assertIsNone(server.parse_finding_line("Target: https://example.com"))
        self.assertIsNone(server.parse_finding_line(""))
        self.assertIsNone(server.parse_finding_line("Extensions: php"))


class GuardTests(unittest.TestCase):
    def test_blocked_hosts(self):
        self.assertTrue(server.is_blocked_host("169.254.169.254"))
        self.assertTrue(server.is_blocked_host("metadata.google.internal"))
        self.assertFalse(server.is_blocked_host("example.com"))
        self.assertFalse(server.is_blocked_host("127.0.0.1"))

    def test_sanitize_proxy_env_drops_ipv6_literals(self):
        env = server.sanitize_proxy_env(
            {"NO_PROXY": "localhost,127.0.0.1,[::1],fd8b::1,example.com", "PATH": "/bin"})
        self.assertEqual(env["NO_PROXY"], "localhost,127.0.0.1,example.com")
        self.assertEqual(env["PATH"], "/bin")

    def test_loopback_detection(self):
        self.assertTrue(server.is_loopback("127.0.0.1"))
        self.assertTrue(server.is_loopback("localhost"))
        self.assertFalse(server.is_loopback("0.0.0.0"))


if __name__ == "__main__":
    unittest.main()
