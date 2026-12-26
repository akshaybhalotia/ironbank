"""Test the check of the text of the docs (``tools/check_text.py``).

The tests show the patterns that the check finds, the parts of a file that
it does not examine, and the report.
"""

import io
import tempfile
from contextlib import redirect_stdout
from pathlib import Path
from textwrap import dedent
from unittest import TestCase

from tools import check_text


def hits(md: str) -> list[str]:
    """Check some Markdown and make a list of the problems.

    :param md: The text to examine.
    :returns: Each problem, as ``line:column: rule: text``.
    """
    found, _ = check_text.check_file(dedent(md), "x.md")
    return [f"{h.line}:{h.column}: {h.rule}: {h.text}" for h in found]


def long(md: str) -> list[str]:
    """Check some Markdown and make a list of the long sentences.

    :param md: The text to examine.
    :returns: Each long sentence, as ``line:column: words``.
    """
    _, found = check_text.check_file(dedent(md), "x.md")
    return [f"{h.line}:{h.column}: {h.rule}" for h in found]


def words(count: int) -> str:
    """Make a sentence with a number of words.

    :param count: The number of words.
    :returns: The words and a period.
    """
    return " ".join(["word"] * count) + "."


class PatternTests(TestCase):
    """Test the patterns that the check finds."""

    def test_a_semicolon_in_prose_a_heading_and_a_table(self):
        md = "Do this; then that.\n\n## A; B\n\n| A | B; C |\n|---|---|\n"
        self.assertEqual(
            hits(md),
            ["1:8: semicolon: ;", "3:5: semicolon: ;", "5:8: semicolon: ;"],
        )

    def test_contractions(self):
        self.assertEqual(
            hits("Don't stop. It's here, and you're in. We'll see.\n"),
            [
                "1:1: contraction: Don't",
                "1:13: contraction: It's",
                "1:28: contraction: you're",
                "1:39: contraction: We'll",
            ],
        )
        self.assertEqual(hits("It can\u2019t start.\n"), ["1:4: contraction: can't"])
        self.assertEqual(
            hits("The app's updates and the member's role.\n"),
            [],
            "a possessive is not a contraction",
        )

    def test_british_spellings(self):
        md = (
            "The colour and behaviour of a cancelled entry. Organise the "
            "centre, then analyse it.\n"
        )
        self.assertEqual(
            [h.split(": ")[-1] for h in hits(md)],
            ["colour", "behaviour", "cancelled", "Organise", "centre", "analyse"],
        )
        self.assertEqual(
            hits(
                "The color of a canceled entry, a cancellation, the analyses, "
                "a promise, a surprise and the exercise.\n"
            ),
            [],
            "American spellings and words that end in -ise",
        )


class SkippedPartsTests(TestCase):
    """Test the parts of a file that the check does not examine."""

    def test_code_comments_links_urls_and_tags(self):
        md = """\
            ```sh
            a; b  # don't
            ```

            Run `a; b` and see [the colors](./colours.md#don't).
            <!-- don't;
            colour -->
            See https://example.test/a;b and <img alt="don't">.
            ~~~
            colour;
            ~~~
        """
        self.assertEqual(hits(md), [])

    def test_quoted_text_can_have_contractions(self):
        self.assertEqual(
            hits("The button says \"Don't remind me\" or \u201cWe're in\u201d.\n"),
            [],
        )

    def test_parentheses_are_still_examined(self):
        self.assertEqual(hits("A note (don't).\n"), ["1:9: contraction: don't"])


class MdxTests(TestCase):
    """Test the parts of an MDX file that the check does not examine."""

    def test_the_frontmatter_comments_and_component_tags(self):
        mdx = dedent("""\
            ---
            title: "Don't; stop"
            description: The colour of it; don't.
            ---

            import { Steps } from '@astrojs/starlight/components';

            :::note
            A note; with a semicolon.
            :::
            {/* CHECK: don't; colour */}
            <details>
            <summary>{"It says \\"Don't; stop.\\""}</summary>
            The app doesn't.
            </details>
        """)
        found, _ = check_text.check_file(mdx, "a.mdx")
        self.assertEqual(
            [f"{h.line}:{h.column}: {h.rule}: {h.text}" for h in found],
            ["9:7: semicolon: ;", "14:9: contraction: doesn't"],
        )

    def test_an_import_line_in_markdown_is_prose(self):
        found, _ = check_text.check_file("import a; b\n", "a.md")
        self.assertEqual([h.rule for h in found], ["semicolon"])

    def test_a_markdown_file_keeps_its_frontmatter(self):
        md = "---\ntitle: a; b\n---\n"
        found, _ = check_text.check_file(md, "a.md")
        self.assertEqual([h.rule for h in found], ["semicolon"])

    def test_the_frontmatter_must_be_at_the_start(self):
        mdx = "Text.\n\n---\nA; b.\n---\n"
        found, _ = check_text.check_file(mdx, "a.mdx")
        self.assertEqual([h.rule for h in found], ["semicolon"])


class LongSentenceTests(TestCase):
    """Test the count of the sentences with more than 25 words."""

    def test_the_limit_is_25_words(self):
        self.assertEqual(long(words(25) + "\n"), [])
        self.assertEqual(long(words(26) + "\n"), ["1:1: 26 words"])

    def test_a_sentence_can_continue_on_the_next_line(self):
        md = "Short. " + words(13) + "\n" + words(13) + "\n"
        self.assertEqual(long(md), [])
        md = "Short. " + words(13)[:-1] + "\n  " + words(13) + "\n"
        self.assertEqual(long(md), ["1:8: 26 words"])

    def test_the_ends_of_a_sentence(self):
        self.assertEqual(
            long("- **Label:** " + words(25) + "\n"), [], "a colon ends a label"
        )
        self.assertEqual(
            long("| " + words(20) + " | " + words(20) + " |\n"),
            [],
            "each cell of a table is one sentence",
        )
        self.assertEqual(
            long("## A heading\n" + words(20) + "\n"),
            [],
            "a heading is a different block",
        )
        self.assertEqual(
            long("- " + words(20) + "\n- " + words(20) + "\n"),
            [],
            "each list item is a different block",
        )

    def test_code_and_parentheses_count_as_one_word(self):
        md = words(20)[:-1] + " `a b c d e f` (g h i j k l m).\n"
        self.assertEqual(long(md), [])


class ReportTests(TestCase):
    """Test the files that the check reads, the report and the exit status."""

    def test_excluded_files(self):
        for path in (
            "init_prompt.md",
            "tool_spec/a.md",
            "CODE_OF_CONDUCT.md",
            "LICENSE-docs",
            "client/assets/fonts/Monaspace-OFL.txt",
        ):
            self.assertTrue(check_text.excluded(path), path)
        for path in ("README.md", "CHANGELOG.md", "client/device/README.md"):
            self.assertFalse(check_text.excluded(path), path)

    def test_the_report_and_the_exit_status(self):
        with tempfile.TemporaryDirectory() as folder:
            repo = Path(folder)
            (repo / "a.md").write_text("Don't; " + words(30) + "\n")
            (repo / "init_prompt.md").write_text("Don't.\n")
            (repo / "b.md").write_text(words(30) + "\n")
            paths = ["a.md", "b.md", "init_prompt.md"]

            out = io.StringIO()
            with redirect_stdout(out):
                status = check_text.main(["--repo", folder, *paths])
            self.assertEqual(status, 0)
            self.assertEqual(
                out.getvalue().splitlines(),
                [
                    "a.md:1:1: contraction: Don't",
                    "a.md:1:6: semicolon: ;",
                    "Text: 2 files, 2 problems (1 semicolons, 1 contractions, "
                    "0 British spellings), 2 sentences with more than 25 words.",
                ],
            )

            out = io.StringIO()
            with redirect_stdout(out):
                status = check_text.main(
                    ["--repo", folder, "--strict", "--list", *paths]
                )
            self.assertEqual(status, 1)
            lines = out.getvalue().splitlines()
            self.assertIn(
                "a.md:1:1: 31 words: Don't word word word word word word word …", lines
            )
            self.assertIn(
                "b.md:1:1: 30 words: word word word word word word word word …", lines
            )

            (repo / "a.md").write_text(words(3) + "\n")
            with redirect_stdout(io.StringIO()):
                self.assertEqual(
                    check_text.main(["--repo", folder, "--strict", *paths]), 0
                )
