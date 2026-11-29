#!/usr/bin/env python3
"""Unit tests for scripts/migration-drift.py. Offline: no project is contacted."""
from importlib.util import module_from_spec, spec_from_file_location
import json
from pathlib import Path
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parent / 'migration-drift.py'
spec = spec_from_file_location('migration_drift', SCRIPT)
drift_module = module_from_spec(spec)
spec.loader.exec_module(drift_module)

REPO = ['0001_schema_v1', '0060_a', '0060_b', '0062_last_baseline', '0077b_scan_batch', '0127_validate', '0128_cross_aircraft_links']


class DriftTest(unittest.TestCase):
    def test_everything_recorded_is_clean(self):
        applied = ['0077b_scan_batch', '0127_validate', '0128_cross_aircraft_links']
        self.assertEqual(drift_module.drift(REPO, applied), {'missing': [], 'unknown': []})

    def test_names_match_with_or_without_the_number(self):
        applied = ['scan_batch', '0127_VALIDATE.sql', 'cross_aircraft_links']
        self.assertEqual(drift_module.drift(REPO, applied), {'missing': [], 'unknown': []})

    def test_a_skipped_file_is_missing(self):
        applied = ['0077b_scan_batch', '0128_cross_aircraft_links']
        self.assertEqual(drift_module.drift(REPO, applied)['missing'], ['0127_validate'])

    def test_files_up_to_the_baseline_count_as_applied(self):
        self.assertNotIn('0060_a', drift_module.drift(REPO, [])['missing'])
        self.assertIn('0060_a', drift_module.drift(REPO, [], baseline=0)['missing'])

    def test_through_limits_the_checked_range(self):
        applied = ['0077b_scan_batch', '0127_validate']
        self.assertEqual(drift_module.drift(REPO, applied, through=127)['missing'], [])
        self.assertEqual(drift_module.drift(REPO, applied)['missing'], ['0128_cross_aircraft_links'])

    def test_a_name_the_repo_lacks_is_unknown(self):
        applied = ['0077b_scan_batch', '0127_validate', '0128_cross_aircraft_links', 'hotfix_by_hand']
        self.assertEqual(drift_module.drift(REPO, applied)['unknown'], ['hotfix_by_hand'])

    def test_repo_listing_reads_the_real_directory(self):
        stems = drift_module.repo_migrations()
        self.assertIn('0001_schema_v1', stems)
        self.assertEqual(stems, sorted(stems))

    def test_main_reads_a_saved_result_and_fails_on_drift(self):
        with tempfile.TemporaryDirectory() as directory:
            saved = Path(directory) / 'applied.json'
            saved.write_text(json.dumps([{'version': '1', 'name': 'not_a_repo_file'}]))
            self.assertEqual(drift_module.main(['--applied', str(saved), '--through', '62']), 1)
            every = [{'version': str(i), 'name': s} for i, s in enumerate(drift_module.repo_migrations())]
            saved.write_text(json.dumps(every))
            self.assertEqual(drift_module.main(['--applied', str(saved)]), 0)

    def test_project_ref_is_validated_before_any_request(self):
        with self.assertRaises(SystemExit):
            drift_module.applied_from_api('../../v1/other', 'token')


if __name__ == '__main__':
    unittest.main()
