# SPDX-License-Identifier: MIT
import json
import os
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import perf_report  # noqa: E402


def cold(values):
    lines = []
    for handshake, data in values:
        lines += ["timing launch stage=main uptimeMs=0 sinceStartMs=0",
                  f"timing launch stage=engine-handshake uptimeMs=0 sinceStartMs={handshake}",
                  f"timing launch stage=first-rendered uptimeMs=0 sinceStartMs={data - 5}",
                  f"timing launch stage=first-rendered-with-data uptimeMs=0 sinceStartMs={data}"]
    return "\n".join(lines) + "\n"


def cycles(visible, animation, gone):
    lines = []
    for v, a, g in zip(visible, animation, gone):
        lines += ["timing open stage=request elapsedMs=0", f"timing open stage=window-visible elapsedMs={v}",
                  f"timing open stage=page-rendered elapsedMs={v + 20}", f"timing open stage=animation-complete elapsedMs={a}",
                  "timing close stage=request elapsedMs=0", f"timing close stage=gone elapsedMs={g}"]
    return "\n".join(lines) + "\n"


def cpu(seconds, per):
    return "".join(f"{s} {pid} {pct} {name}\n" for s in range(seconds) for pid, pct, name in per)


class PerfReportTests(unittest.TestCase):
    def directory(self, n=10, idle=60, drop=None, detached=None):
        d = tempfile.mkdtemp()
        self.addCleanup(lambda: __import__("shutil").rmtree(d, ignore_errors=True))
        files = {
            "cold-start.log": cold([(300 + i, 900 + 10 * i) for i in range(n)]),
            "attached.log": cycles([100 + i for i in range(n)], [300 + i for i in range(n)], [200 + i for i in range(n)]),
            "idle-cpu.txt": cpu(idle, [(1, 3.0, "app"), (2, 1.5, "webcontent"), (3, 0.5, "gpu")]),
        }
        if detached is None:
            detached = [list(range(450, 460)) for _ in range(4)]
        for i, samples in enumerate(detached, 1):
            files[f"detached-{i}.log"] = cycles([150] * len(samples), samples, [250] * len(samples))
        for name, text in files.items():
            if name != drop:
                with open(os.path.join(d, name), "w") as handle:
                    handle.write(text)
        return d

    def test_percentile_is_nearest_rank(self):
        self.assertEqual(perf_report.percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90), 9)
        self.assertEqual(perf_report.percentile([5], 90), 5)
        self.assertEqual(perf_report.percentile([10, 1], 50), 1)

    def test_detached_budget_uses_rank_36_across_four_batches(self):
        for slow, expected in ((4, 400), (5, 401)):
            with self.subTest(slow=slow):
                batches = [[300] * 10 for _ in range(3)] + [[400] * (10 - slow) + [401] * slow]
                d = self.directory(detached=batches)
                run = subprocess.run([sys.executable, os.path.join(HERE, "perf_report.py"), "--dir", d],
                                     capture_output=True, text=True)
                self.assertEqual(run.returncode, int(slow == 5), run.stdout + run.stderr)
                with open(os.path.join(d, "perf-summary.json")) as handle:
                    result = json.load(handle)
                rows = {r["statistic"]: r for r in result["budgetCheck"] if r["name"] == "detached animation ms"}
                self.assertEqual(set(rows), {"median", "p90"})
                self.assertEqual((rows["median"]["value"], rows["median"]["budget"]), (300, 400))
                self.assertEqual((rows["p90"]["value"], rows["p90"]["budget"]), (expected, 400))
                self.assertEqual(result["sections"]["detached"]["open"]["animationComplete"]["n"], 40)
                self.assertEqual(result["sections"]["detached"]["batchAnimationMs"], batches)
                for i, batch in enumerate(batches, 1):
                    timings = ", ".join(map(str, batch))
                    self.assertIn(f"| {i} | 10 | {timings} |", run.stdout)

    def test_detached_short_batch_is_incomplete_even_in_report_only_mode(self):
        d = self.directory(detached=[[300] * 10 for _ in range(3)] + [[300] * 9])
        run = subprocess.run([sys.executable, os.path.join(HERE, "perf_report.py"), "--dir", d, "--report-only"],
                             capture_output=True, text=True)
        self.assertEqual(run.returncode, 1)
        self.assertIn("detached measurement incomplete: batch 4 has 9 animation samples; expected 10", run.stdout)
        self.assertIn("| 4 | 9 |", run.stdout)
        with open(os.path.join(d, "perf-summary.json")) as handle:
            result = json.load(handle)
        self.assertEqual(result["sections"]["detached"]["open"]["animationComplete"]["n"], 39)
        self.assertFalse([r for r in result["budgetCheck"] if r["name"].startswith("detached ")])

    def test_detached_extra_samples_do_not_make_up_for_an_incomplete_batch(self):
        d = self.directory(detached=[[300] * n for n in (11, 10, 10, 9)])
        result = perf_report.build(d)
        self.assertEqual(result["sections"]["detached"]["open"]["animationComplete"]["n"], 40)
        self.assertIn("detached measurement incomplete: batch 4 has 9 animation samples; expected 10", result["problems"])
        self.assertFalse([r for r in result["budgetCheck"] if r["name"].startswith("detached ")])

    def test_summary_has_median_p90_and_n_per_section(self):
        result = perf_report.build(self.directory(), cores=10)
        self.assertEqual(result["problems"], [])
        attached = result["sections"]["attached"]["open"]["windowVisible"]
        self.assertEqual((attached["n"], attached["median"], attached["p90"]), (10, 104.5, 108))
        self.assertEqual(result["sections"]["detached"]["open"]["animationComplete"]["max"], 459)
        self.assertEqual(result["sections"]["attached"]["close"]["gone"]["n"], 10)
        data = result["sections"]["coldStart"]["firstRenderedWithData"]
        self.assertEqual((data["n"], data["min"], data["max"]), (10, 900, 990))
        idle = result["sections"]["idleCpu"]
        self.assertEqual((idle["samples"], idle["meanPercent"], idle["maxPercent"]), (60, 5.0, 5.0))

    def test_budgets_are_reported_per_metric(self):
        result = perf_report.build(self.directory(), cores=10)
        rows = {(r["name"], r["statistic"]): r for r in result["budgetCheck"]}
        self.assertEqual(rows[("attached visible ms", "median")]["status"], "within")
        self.assertEqual(rows[("detached animation ms", "median")]["status"], "over")
        self.assertEqual(rows[("idle CPU %", "mean")]["status"], "within")
        self.assertEqual(result["problems"], [])

    def test_fewer_than_ten_samples_is_a_problem(self):
        result = perf_report.build(self.directory(n=9), cores=10)
        text = " ".join(result["problems"])
        self.assertIn("attached open window-visible: n=9 < 10", text)
        self.assertIn("coldStart first-rendered-with-data: n=9 < 10", text)

    def test_a_log_with_no_recognised_lines_is_a_problem(self):
        d = self.directory()
        with open(os.path.join(d, "attached.log"), "w") as handle:
            handle.write("open stage=request elapsedMs=0\nopen stage=window-visible elapsedMs=2\n")  # no "timing " prefix
        self.assertIn("attached open window-visible: n=0 < 10", " ".join(perf_report.build(d, cores=10)["problems"]))

    def test_short_idle_and_missing_files_are_problems(self):
        self.assertIn("idle CPU: 30 samples < 60", " ".join(perf_report.build(self.directory(idle=30), cores=10)["problems"]))
        missing = perf_report.build(self.directory(drop="detached-4.log"), cores=10)
        self.assertIn("detached measurement incomplete: batch 4 has 0 animation samples; expected 10", missing["problems"])

    def test_legacy_detached_log_is_reported_as_incomplete(self):
        d = self.directory(detached=[])
        with open(os.path.join(d, "detached.log"), "w") as handle:
            handle.write(cycles([150] * 10, [300] * 10, [250] * 10))
        result = perf_report.build(d)
        self.assertEqual(result["sections"]["detached"]["open"]["animationComplete"]["n"], 10)
        self.assertTrue(any("detached measurement incomplete" in p for p in result["problems"]))
        self.assertFalse([r for r in result["budgetCheck"] if r["name"].startswith("detached ")])

    def test_markdown_table_prints_budgets(self):
        text = perf_report.markdown(perf_report.build(self.directory(), cores=10))
        self.assertIn("| attached open: visible (ms) | 10 | 104.5 | 108 |", text)
        self.assertIn("budget 200", text)
        self.assertIn("budgets enforced", text)
        self.assertIn("Over budget:", text)
        self.assertIn("- PERF OVER BUDGET: detached animation ms median = 454.5 > budget 400", text)
        self.assertNotIn("porthole", text)

    def test_over_budget_lines_name_each_metric(self):
        lines = perf_report.over_budget(perf_report.build(self.directory(), cores=10))
        self.assertEqual(lines, ["PERF OVER BUDGET: detached animation ms median = 454.5 > budget 400",
                                 "PERF OVER BUDGET: detached animation ms p90 = 458 > budget 400"])
        self.assertEqual(perf_report.over_budget(perf_report.build(self.directory(), cores=10) | {"budgetCheck": []}), [])

    def test_command_line_fails_on_an_over_budget_number_unless_report_only(self):
        d = self.directory()
        run = subprocess.run([sys.executable, os.path.join(HERE, "perf_report.py"), "--dir", d, "--cores", "10"], capture_output=True, text=True)
        self.assertEqual(run.returncode, 1)
        self.assertIn("PERF OVER BUDGET: detached animation ms median = 454.5 > budget 400", run.stderr)
        self.assertIn("PERF OVER BUDGET: detached animation ms p90 = 458 > budget 400", run.stderr)
        soft = subprocess.run([sys.executable, os.path.join(HERE, "perf_report.py"), "--dir", d, "--cores", "10", "--report-only"], capture_output=True, text=True)
        self.assertEqual(soft.returncode, 0, soft.stderr)
        self.assertIn("PERF OVER BUDGET", soft.stderr)

    def test_idle_cpu_over_budget_fails(self):
        d = self.directory()
        with open(os.path.join(d, "idle-cpu.txt"), "w") as handle:
            handle.write(cpu(60, [(1, 9.0, "app"), (2, 4.0, "webcontent")]))
        self.assertIn("PERF OVER BUDGET: idle CPU % mean = 13 > budget 10", perf_report.over_budget(perf_report.build(d, cores=10)))

    def test_command_line_writes_json_and_markdown_and_fails_on_a_problem(self):
        good = self.directory()
        run = subprocess.run([sys.executable, os.path.join(HERE, "perf_report.py"), "--dir", good, "--cores", "10", "--report-only"], capture_output=True, text=True)
        self.assertEqual(run.returncode, 0, run.stderr)
        with open(os.path.join(good, "perf-summary.json")) as handle:
            self.assertEqual(json.load(handle)["required"], 10)
        self.assertTrue(os.path.exists(os.path.join(good, "perf-summary.md")))
        bad = self.directory(n=3)
        self.assertEqual(subprocess.run([sys.executable, os.path.join(HERE, "perf_report.py"), "--dir", bad], capture_output=True, text=True).returncode, 1)
        self.assertTrue(os.path.exists(os.path.join(bad, "perf-summary.json")))


    def test_D714_te_numbers_are_optional_and_listed_as_not_measured_when_absent(self):
        result = perf_report.build(self.directory(), cores=10)
        self.assertEqual(result["problems"], [])
        text = perf_report.markdown(result)
        self.assertIn("TE: Glance open, animation complete (ms)", text)
        self.assertIn("TE: Deck open and idle, CPU %", text)
        self.assertFalse([c for c in result["budgetCheck"] if c["name"].startswith("TE ")])

    def test_D714_te_numbers_are_summarized_and_held_to_their_budgets(self):
        d = self.directory()
        with open(os.path.join(d, "te-motion.txt"), "w") as handle:
            handle.write("".join(f"glance-open {190 + i}\nglance-close {300}\nwidget-redraw 1.5\n" for i in range(10)))
        with open(os.path.join(d, "te-deck-idle-cpu.txt"), "w") as handle:
            handle.write(cpu(60, [(1, 0.5, "app"), (2, 0.4, "webcontent")]))
        result = perf_report.build(d, cores=10)
        self.assertEqual(result["problems"], [])
        status = {(c["name"], c["statistic"]): c["status"] for c in result["budgetCheck"]}
        self.assertEqual(status[("TE Glance open, animation complete (ms)", "median")], "within")
        self.assertEqual(status[("TE Glance close, gone (ms)", "p90")], "over")
        self.assertEqual(status[("TE widget redraw (ms per redraw)", "median")], "within")
        self.assertEqual(status[("TE Deck idle CPU %", "mean")], "within")
        text = perf_report.markdown(result)
        self.assertIn("| Glance open, animation complete (ms) | 10 |", text)
        self.assertNotIn("TE: Glance open, animation complete (ms)", text)
        self.assertIn("TE: Deck open, animation complete (ms)", text)

    def test_D714_every_measurement_is_one_row_of_one_table_before_the_budget_table(self):
        idle_row = "TE Deck idle CPU (% of one core, per second)"
        for motion, idle in ((False, False), (True, False), (False, True), (True, True)):
            with self.subTest(motion=motion, idle=idle):
                d = self.directory()
                if motion:
                    with open(os.path.join(d, "te-motion.txt"), "w") as handle:
                        handle.write("".join(f"{key} {3 + i / 10}\n" for key in perf_report.TE_MOTION for i in range(10)))
                if idle:
                    with open(os.path.join(d, "te-deck-idle-cpu.txt"), "w") as handle:
                        handle.write(cpu(60, [(1, 0.5, "app"), (2, 0.4, "webcontent")]))
                lines = perf_report.markdown(perf_report.build(d, cores=10)).split("\n")
                for label in [label for label, _ in perf_report.TE_MOTION.values()]:
                    self.assertEqual(sum(line.startswith(f"| {label} |") for line in lines), int(motion), label)
                self.assertEqual(sum(line.startswith(f"| {idle_row} |") for line in lines), int(idle))
                # One table: every line from its header to the blank line is a row, and the budget table's header comes right after.
                start, budget = lines.index("| measurement | n | median | p90 | min | max |"), lines.index("| budget | statistic | measured | budget | |")
                self.assertEqual(lines[budget - 1], "")
                table = lines[start:budget - 1]
                self.assertTrue(all(line.startswith("| ") or line.startswith("|---") for line in table), table)
                self.assertEqual(len(table), len(set(table)))

    def test_D714_too_few_te_samples_is_a_measurement_problem(self):
        d = self.directory()
        with open(os.path.join(d, "te-motion.txt"), "w") as handle:
            handle.write("glance-open 190\n")
        self.assertIn("TE glance-open: n=1 < 10", perf_report.build(d, cores=10)["problems"])

if __name__ == "__main__":
    unittest.main()
