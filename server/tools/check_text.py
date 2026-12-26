"""Check the text of the Markdown and MDX docs for some general patterns.

STYLE.md tells that the docs use Simplified Technical English (STE). This
check does not have the STE dictionary, and it does not examine the words.
It finds only these general patterns in the prose:

- a semicolon.
- a contraction, for example "don't" or "it's".
- a British spelling, from a short list in this file, for example "colour".

These patterns are problems. The check also counts the sentences that have
more than 25 words. These sentences are not problems. A person examines
each one.

The check does not examine code blocks, inline code, link targets, URLs,
HTML tags and comments, and quoted text ("..." and the curly quotes). Quoted
text can be product copy, and friendly copy can have contractions.

The check also reads MDX files (``.mdx``), for the user guide in
``user-docs/``. In these files, it also does not examine the frontmatter and
the MDX comments (``{/* ... */}``) and the import and export lines. It does
not examine the component tags (for example ``<Steps>``), because they are
the same as HTML tags. A string in an expression (``{"..."}``) is quoted
text.

Run the check with ``bin/docs``. It gives a report and stops with exit status
0. With ``--strict``, it stops with exit status 1 if it finds a problem.
"""

import argparse
import re
import sys
from bisect import bisect_right
from dataclasses import dataclass
from fnmatch import fnmatch
from itertools import accumulate
from pathlib import Path

# The files that the check does not examine (STYLE.md, "Where STE does not
# apply"). Tallybound did not write some of them. The others stay as the owner
# wrote them.
EXCLUDED = (
    "init_prompt.md",
    "tool_spec/*",
    "CODE_OF_CONDUCT.md",
    "LICENSE*",
    "*-OFL.txt",
)
# A sentence with more words than this is in the report (STYLE.md, rule 6).
LONG = 25

# A contraction: "n't", "'re", "'ll", "'ve", "'m" and "'d" after a word, and
# "'s" after the words where it is not a possessive.
CONTRACTION = re.compile(
    r"\b[A-Za-z]+(?:n't|'re|'ll|'ve|'m|'d)\b"
    r"|\b(?:it|that|there|here|what|who|where|when|why|how|he|she|let)'s\b",
    re.IGNORECASE,
)
# British spellings and their families. The list is short and general. It
# has only words where the American form is different and has no other
# meaning.
BRITISH = re.compile(
    r"\b(?:"
    # -our for -or
    r"(?:col|behavi|fav|hon|lab|neighb|flav|hum|harb|rum|arm|vap|savi)our\w*"
    # -ise and -isation for -ize and -ization
    r"|(?:organ|recogn|real|priorit|normal|initial|serial|custom|optim|summar"
    r"|author|final|minim|maxim|sanit|synchron|categor|apolog|emphas|util"
    r"|standard|visual|memor|local|random|token|anonym|capital|central|special"
    r"|stabil|neutral|digit|famil|character|critic|legal|modern"
    r"|personal)is(?:e|es|ed|ing|er|ers|ation|ations)"
    # -yse for -yze (but "analyses" is also the plural of "analysis")
    r"|(?:analy|paraly|cataly)s(?:e|ed|ing|er|ers)"
    # -tre for -ter
    r"|(?:cent|theat|lit|fib|calib|spect|lust|somb|meag)res?"
    r"|centr(?:ed|ing)"
    # a double l before -ed, -ing and -er
    r"|(?:cancel|travel|model|label|signal|fuel|level|total|channel|tunnel"
    r"|dial|marshal|counsel|equal|jewel|rival)l(?:ed|ing|er|ers)"
    # other words
    r"|(?:catalogue|analogue|programme|cheque|grey|licence|defence|offence"
    r"|pretence|practise|artefact|ageing|sceptic|manoeuvre|jewellery"
    r"|fulfil|fulfilment|enrol|enrolment|instalment|skilful|wilful|aluminium"
    r"|plough|mould|tyre|kerb)(?:s|d|ed|ing|al|ally)?"
    r")\b",
    re.IGNORECASE,
)
# Fenced code blocks.
FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})")
# The parts of a line to hide. A part in ONE_WORD counts as one word. A part in
# NO_WORD does not count.
ONE_WORD = re.compile(
    r"(`+).+?\1"  # inline code
    r'|"[^"\n]*"|“[^”\n]*”'  # quoted text
    r"|https?://[^\s)>\]]+"  # a URL
    r"|&#?\w+;"  # an HTML entity
)
# Text in parentheses counts as one word (STYLE.md, rule 8). The check still
# examines its patterns.
PARENTHESES = re.compile(r"\([^()\n]*\)")
NO_WORD = re.compile(
    r"(?<=\])\([^)\n]*\)"  # a link target
    r"|(?<=\])\[[^\]\n]*\]"  # a reference link
    r"|^ {0,3}\[[^\]\n]+\]:.*$"  # a link definition
    r"|</?[A-Za-z][^>\n]*>",  # an HTML tag
    re.MULTILINE,
)
COMMENT = re.compile(r"<!--.*?-->", re.DOTALL)
# The frontmatter at the start of an MDX file, and the MDX comments.
FRONTMATTER = re.compile(r"\A---\n.*?^---$", re.DOTALL | re.MULTILINE)
MDX_COMMENT = re.compile(r"\{/\*.*?\*/\}", re.DOTALL)
# An import or an export line of MDX, for example the import of a component.
MDX_ESM = re.compile(r"^(?:import|export)\s.*$", re.MULTILINE)
# A string in an MDX expression, for example the title of a question in
# <summary>{"..."}</summary>. It is quoted text, with escaped quotes in it.
MDX_STRING = re.compile(r'\{"(?:[^"\\\n]|\\.)*"\}')
# The start of a block: a heading, a list item, a table row or a quote.
BLOCK_START = re.compile(r"^\s*(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|\||>)")
# The end of a sentence, before a space, the end of the line or the end of a
# bold label. It is one character. For the word count, a colon is the same as
# a period (STYLE.md, rule 8), and a cell of a table is one sentence.
SENTENCE_END = re.compile(r"[.!?:](?=\**(?:\s|$))|\|")
WORD = re.compile(r"[A-Za-z0-9][\w'\u2019-]*")


@dataclass(frozen=True)
class Hit:
    """One pattern that the check found in one file."""

    path: str
    line: int
    column: int
    rule: str
    text: str

    def __str__(self) -> str:
        """Give the hit as one line that an editor or a CI log can link to.

        :returns: The path, the line, the column, the rule and the text.
        """
        return f"{self.path}:{self.line}:{self.column}: {self.rule}: {self.text}"


def excluded(path: str) -> bool:
    """Tell if the check does not examine a file.

    :param path: The path of the file, from the top folder of the repository.
    :returns: True if the path agrees with a pattern in ``EXCLUDED``.
    """
    return any(fnmatch(path, pattern) for pattern in EXCLUDED)


def blank(text: str) -> str:
    """Replace each character with a space, but keep the line breaks.

    :param text: The text to hide.
    :returns: Text with the same length and the same lines.
    """
    return re.sub(r"[^\n]", " ", text)


def hide(md: str, mdx: bool = False) -> str:
    """Hide the parts of a Markdown file that are not prose.

    The text keeps its length, its lines and its columns. Thus a hit in the
    prose has the same line and column as in the file.

    :param md: The text of the file.
    :param mdx: True for an MDX file. Then the frontmatter, the MDX
        comments and the import and export lines are also hidden. A string
        in an expression changes to one letter, as quoted text does.
    :returns: The text with spaces in place of the code blocks, the comments,
        the link targets and the HTML tags. Inline code, quoted text, URLs
        and HTML entities change to one letter, which counts as one word.
    """
    if mdx:
        md = FRONTMATTER.sub(lambda m: blank(m.group()), md)
        md = MDX_COMMENT.sub(lambda m: blank(m.group()), md)
        md = MDX_ESM.sub(lambda m: blank(m.group()), md)
        md = MDX_STRING.sub(lambda m: "x" + blank(m.group())[1:], md)
    lines, fence = [], ""
    for line in md.split("\n"):
        mark = FENCE.match(line)
        if fence:
            if mark and mark.group(1)[0] == fence[0] and mark.group(1) >= fence:
                fence = ""
            lines.append(blank(line))
        elif mark:
            fence = mark.group(1)
            lines.append(blank(line))
        else:
            lines.append(line)
    text = COMMENT.sub(lambda m: blank(m.group()), "\n".join(lines))
    text = NO_WORD.sub(lambda m: blank(m.group()), text)
    return ONE_WORD.sub(lambda m: "x" + blank(m.group())[1:], text)


def check_patterns(prose: str, path: str) -> list[Hit]:
    """Find the semicolons, the contractions and the British spellings.

    :param prose: The text of the file, after ``hide``.
    :param path: The path of the file, for the report.
    :returns: The hits, in the sequence of the text.
    """
    hits = []
    for number, line in enumerate(prose.split("\n"), 1):
        found = [(m.start(), "semicolon", ";") for m in re.finditer(";", line)]
        found += [
            (m.start(), "contraction", m.group())
            for m in CONTRACTION.finditer(line.replace("\u2019", "'"))
        ]
        found += [
            (m.start(), "british-spelling", m.group()) for m in BRITISH.finditer(line)
        ]
        hits += [
            Hit(path, number, col + 1, rule, text) for col, rule, text in sorted(found)
        ]
    return hits


def blocks(prose: str) -> list[list[tuple[int, int, str]]]:
    """Put the lines of the prose together into blocks.

    A block is a paragraph, a list item, a heading or a table row. A blank
    line or the start of a different block ends a block.

    :param prose: The text of the file, after ``hide``.
    :returns: For each block, its lines. Each line has its number, the column
        where its text starts, and its text without the spaces at the ends.
    """
    found: list[list[tuple[int, int, str]]] = []
    previous_blank = True
    for number, line in enumerate(prose.split("\n"), 1):
        text = line.strip()
        if not text:
            previous_blank = True
            continue
        if (
            previous_blank
            or BLOCK_START.match(line)
            or found[-1][-1][2].startswith(("#", "|"))
        ):
            found.append([])
        found[-1].append((number, len(line) - len(line.lstrip()) + 1, text))
        previous_blank = False
    return found


def long_sentences(prose: str, path: str) -> list[Hit]:
    """Find the sentences that have more than ``LONG`` words.

    :param prose: The text of the file, after ``hide``.
    :param path: The path of the file, for the report.
    :returns: One hit for each long sentence, at its first word. The text of
        the hit gives the number of words and the start of the sentence.
    """
    hits = []
    one_word = PARENTHESES.sub(lambda m: "x" + blank(m.group())[1:], prose)
    for block in blocks(one_word):
        # The text of the block on one line, and where each line starts in it.
        text = " ".join(line for _, _, line in block)
        starts = list(accumulate((len(line) + 1 for _, _, line in block), initial=0))
        position = 0
        for sentence in SENTENCE_END.split(text):
            words = list(WORD.finditer(sentence))
            if len(words) > LONG:
                at = position + words[0].start()
                index = bisect_right(starts, at) - 1
                number, column, _ = block[index]
                summary = " ".join(w.group() for w in words[:8])
                hits.append(
                    Hit(
                        path,
                        number,
                        column + at - starts[index],
                        f"{len(words)} words",
                        f"{summary} …",
                    )
                )
            # Each end of a sentence is one character.
            position += len(sentence) + 1
    return hits


def check_file(md: str, path: str) -> tuple[list[Hit], list[Hit]]:
    """Check the text of one Markdown or MDX file.

    :param md: The text of the file.
    :param path: The path of the file, for the report. A path that ends in
        ``.mdx`` is an MDX file.
    :returns: The problems, and the long sentences.
    """
    prose = hide(md, mdx=path.endswith(".mdx"))
    return check_patterns(prose, path), long_sentences(prose, path)


def main(argv: list[str] | None = None) -> int:
    """Check the Markdown files and show the report.

    :param argv: The arguments of the command. None gives the arguments of the
        process.
    :returns: The exit status. It is 1 if ``--strict`` is given and the check
        finds a problem. If not, it is 0.
    """
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "paths",
        nargs="*",
        help="the Markdown and MDX files, from the top folder of the repository",
    )
    parser.add_argument(
        "--repo",
        type=Path,
        default=Path(__file__).resolve().parents[2],
        help="the repository root",
    )
    parser.add_argument(
        "--strict", action="store_true", help="exit 1 if the check finds a problem"
    )
    parser.add_argument(
        "--list", action="store_true", help="print each long sentence too"
    )
    args = parser.parse_args(argv)
    paths = sorted(p for p in args.paths if not excluded(p))
    problems, long = [], []
    for path in paths:
        found, sentences = check_file((args.repo / path).read_text(), path)
        problems += found
        long += sentences
    if problems:
        print("\n".join(map(str, problems)))
    if args.list and long:
        print("Sentences with more than 25 words (only a report):")
        print("\n".join(map(str, long)))
    count = {
        rule: sum(1 for p in problems if p.rule == rule)
        for rule in ("semicolon", "contraction", "british-spelling")
    }
    print(
        f"Text: {len(paths)} files, {len(problems)} problems "
        f"({count['semicolon']} semicolons, {count['contraction']} contractions, "
        f"{count['british-spelling']} British spellings), "
        f"{len(long)} sentences with more than {LONG} words."
    )
    return 1 if args.strict and problems else 0


if __name__ == "__main__":
    sys.exit(main())
