/* Fixture for the HTML prototype. Edit copy here.
   Card faces and layout live in index.html. Node ids must match. */
window.ULTRA = {
  graphVersion: 7,
  file: 'content-pipeline.graph',

  models: {
    zcode: ['zcode-default'],
    codex: ['gpt-5.2-codex'],
    claude: ['claude-sonnet'],
    gemini: ['gemini-2.5-pro'],
    grok: ['grok-4'],
  },

  nodes: {
    'node-source': {
      model: 'zcode-default',
      md: 'source.md',
      purpose: 'Read the brief and name the audience.',
    },
    'node-outline': {
      model: 'grok-4',
      md: 'outline.md',
      purpose: 'Turn the brief into the outline the draft follows.',
    },
    'node-draft': {
      model: 'claude-sonnet',
      md: 'draft.md',
      purpose: 'Write the draft the later agents review.',
    },
    'node-checker': {
      model: 'claude-sonnet',
      md: 'checker.md',
      purpose: 'Read the draft and say whether it holds.',
    },
    'node-publish': {
      model: 'claude-sonnet',
      md: 'publish.md',
      purpose: 'Write the summary, cites as link + id.',
    },
  },

  edges: [
    { id: 'edge-outline', source: 'node-source', target: 'node-outline' },
    { id: 'edge-draft', source: 'node-outline', target: 'node-draft' },
    { id: 'edge-check', source: 'node-draft', target: 'node-checker' },
    { id: 'edge-publish', source: 'node-checker', target: 'node-publish' },
  ],

  order: ['node-source', 'node-outline', 'node-draft', 'node-checker', 'node-publish'],

  budgets: {
    'node-source': 2000,
    'node-outline': 2000,
    'node-draft': 2000,
    'node-checker': 2000,
    'node-publish': 2000,
  },

  /* Materials already compiled onto each graph agent. Studio compiles the agent open in the editor. */
  attach: {
    'node-source': { used: 1300, budget: 2000, skills: ['skill: pdf', 'block: tone'] },
    'node-outline': { used: 900, budget: 2000, skills: ['block: tone'] },
    'node-draft': { used: 1600, budget: 2000, skills: ['skill: pdf', 'block: tone'] },
    'node-checker': { used: 2400, budget: 2000, skills: ['skill: pdf', 'ADR-0008', 'block: tone'] },
    'node-publish': { used: 1500, budget: 2000, skills: ['skill: pdf', 'block: cite'] },
  },

  compiled: {
    'node-source': 'source.md — compiled with pdf and tone. Read the brief and name the audience.',
    'node-outline': 'outline.md — compiled with the tone block. Turn the brief into the outline.',
    'node-draft': 'draft.md — compiled with pdf and tone. Write the draft the later agents review.',
    'node-checker': 'checker.md — skills exceed the 2,000 tok budget. Compile refused.',
    'node-publish': 'publish.md — compiled with pdf and cite. Write the summary, cites as link + id.',
  },

  handoff: {
    'node-source': {
      sentence: 'audience: platform engineers',
      body: 'Read the brief.\nAudience is platform engineers.',
    },
    'node-outline': {
      sentence: 'audience, claims, cite format',
      body: '1. Audience\n2. Claims\n3. Cite format: link + id',
    },
    'node-draft': {
      sentence: 'draft written for platform engineers',
      body: 'The draft follows the outline.\nCites are link + id.',
    },
    'node-checker': {
      sentence: 'the draft holds',
      body: 'Cite format, tone, and audience hold.',
    },
    'node-publish': {
      sentence: 'summary written, cites are link + id',
      body: 'Wrote the summary.\nCites: link + id.',
    },
  },

  phases: {
    idle: {
      nodes: {},
      headline: 'No run yet',
    },
    review: {
      nodes: {},
      headline: 'Waiting for review',
    },
    running: {
      nodes: {
        'node-source': 'ok',
        'node-outline': 'running',
        'node-draft': 'queued',
        'node-checker': 'queued',
        'node-publish': 'queued',
      },
      headline: 'Running',
      left: {
        'node-outline': {
          sentence: 'audience, claims, cite format',
          body: '1. Audience\n2. Claims\n3. Cite format: link + id\n\nOutline is still waiting.',
        },
      },
    },
    'checker-failed': {
      nodes: {
        'node-source': 'ok',
        'node-outline': 'ok',
        'node-draft': 'ok',
        'node-checker': 'failed',
        'node-publish': 'skipped',
      },
      headline: 'Checker failed',
      left: {
        'node-checker': {
          sentence: 'the draft does not hold',
          body: 'The draft does not hold.\nCites are bare urls. Cite format is link + id.',
        },
        'node-publish': {
          sentence: 'did not run',
          body: 'Checker reported a fail. Publish did not run.',
        },
      },
    },
    cancelled: {
      nodes: {
        'node-source': 'ok',
        'node-outline': 'killed',
        'node-draft': 'queued',
        'node-checker': 'queued',
        'node-publish': 'queued',
      },
      headline: 'Cancelled',
      left: {
        'node-outline': {
          sentence: 'operator stopped the run',
          body: 'The operator stopped the run while Outline was waiting.',
        },
      },
    },
    finished: {
      nodes: {
        'node-source': 'ok',
        'node-outline': 'ok',
        'node-draft': 'ok',
        'node-checker': 'ok',
        'node-publish': 'ok',
      },
      headline: 'Finished',
    },
  },

  transcripts: {
    'node-source': ['$ zcode --prompt source.md', 'reading brief…'],
    'node-outline': ['$ grok -p outline.md', '1. Audience', '2. Claims'],
    'node-draft': ['$ claude -p draft.md', 'writing the draft from the outline'],
    'node-checker': ['$ claude -p checker.md', 'reading draft.md'],
    'node-publish': ['$ claude -p publish.md', 'writing the summary'],
  },

  library: [
    {
      path: "skills/frontend-design.md",
      tokens: 2364,
      source: "anthropics/skills",
      text: "Source: [frontend-design](https://skills.sh/anthropics/skills/frontend-design). Apache-2.0.\n\n---\nname: frontend-design\ndescription: Guidance for distinctive, intentional visual design when building new UI or reshaping an existing one. Helps with aesthetic direction, typography, and making choices that don't read as templated defaults.\nlicense: Complete terms in LICENSE.txt\n---\n\n# Frontend Design\n\nApproach this as the design lead at a design studio known for giving every client a distinct visual identity that is not mistaken for anyone else's. This client has already rejected proposals that felt cliché or templated, and is paying for a distinctive point of view: make deliberate, opinionated choices about palette, typography, and layout that are specific to this brief, and take aesthetic risk if justified.\n\n## Ground your designs in the subject matter\n\nIf the brief does not identify what the product or subject matter is, identify it yourself before designing, and confirm with the client. You can come up with one concrete subject, the design's audience, and the design's primary job, as a proposal. If there's any information in your memory about the client's preferences or context about what they're building, use that as a hint. The subject's industry, subject matter, materials, and vernacular are where distinctive visual choices come from — a design for a toy for girls aged 8–11 will be very aesthetically different from a dashboard for financial analysts. Build with the brief's real content and subject matter throughout.\n\n## Design principles\n\nFor web designs, the hero is the first thing viewers will see. Open with the most characteristic thing in the subject's world, in the form that is most appropriate: a headline, an image, an animation, a live demo, an interactive moment, or other treatments. Be deliberate with your choice: a big number with a small label, supporting stats, and a gradient accent is the default treatment, so only use it if that's truly the best option.\n\nTypography carries the personality of the page. You don't need a different typeface for display or headline text and body content: use one family or two, and if two, make them clearly distinct.\n\nChoose your typefaces deliberately, not the default families you would reach for on any other project, and set a clear type scale following the default guidance of The Elements of Typographic Style with intentional weights, widths, and spacing. When type is used as a headline or visual element, use the type treatment itself as an active part of the design, not a neutral delivery vehicle for the content.\n\nDefault to line lengths of less than 80 characters. Serif typefaces can have slightly longer line lengths; give serif body text slightly more line-height than a sans-serif.\n\nAvoid these default typographic treatments; they are the commonest tells of a generated page:\n- Accenting just a single word or phrase in a headline, like putting one word in italic/bold or a different color.\n- Using all caps for labels.\n- Adding unnecessary typographic labels above content.\n\nVisual structure is information. Structural devices like outlines, borders, numbering, eyebrows, dividers, labels, etc., encode useful information about the content rather than decorate it. Many generic designs use numbered markers (01 / 02 / 03), but that's only appropriate if the content actually is a sequence — like a stepped process or a timeline. Before adding numbered markers, check the content really is a sequence.\n\nUse non-user-triggered motion sparingly and deliberately, only to draw attention. A single orchestrated moment — one page-load sequence or one reveal — lands better than scattered effects; fade-and-slide-up entrances on each section and hover transitions on every card are the generic default and read as AI-generated. Motion that answers a person's action (opening, expanding, confirming) is welcome when it shows what changed.\n\nConsider written content carefully. Often a design brief may not contain real content, and it's up to you to come up with copy and placeholder content. Copy can make a design feel as templated as the design itself. See the below section on writing for more guidance.\n\n## Process: plan, review against the brief, build, critique\n\nFor calibration, AI-generated design right now clusters around some traits:\n1. a warm cream background (near #F4F1EA) with a high-contrast serif display and a terracotta or warm-clay accent (often near #D97757 — Anthropic's own Claude-interaction accent, so on a user's brief it reads as a tell);\n2. a near-black background with a single bright acid-green or vermilion accent;\n3. a broadsheet-style layout with hairline rules, zero border-radius, and dense newspaper-like columns;\n4. the SaaS-card kit: content chopped into identical rounded cards, one border-radius on everything regardless of hierarchy, the same soft grey shadow (rgba(0,0,0,.1)) under each, and gradient washes as decoration;\n5. template chrome that appears whatever the subject: a tracked-out ALL-CAPS eyebrow label above every heading; meta strings joined with middle dots ('A · B · C'); labels built as 'WORD — fragment' with a spaced em dash; tinted near-black (#0B0B0B, #111) standing in for black; a monospace face for small data labels; a '→' appended to link and button text.\n\nAll traits are legitimate for some briefs, but they are defaults rather than choices, and they appear regardless of subject. Where the brief pins down a visual direction, follow it exactly — the brief's own words always win, including when it asks for one of these looks. Where it leaves an axis free, don't spend that freedom on one of these defaults. As with a hired human designer, there's often a careful balance between doing what you're good at and taking each project as a chance to experiment and learn.\n\nWork in two passes. First, brainstorm a short design plan based on the client's design brief: create a compact token system with color, type, layout, and principles.\n- Color: describe the core base palette as 4–6 named hex values.\n- Type: the typefaces and their roles.\n- Layout: a layout concept, using one-sentence prose descriptions and ASCII wireframes to ideate and compare. Include alignment guidance; should the content be left aligned, center aligned, justified?\n- Principles: the high-level guidance for what makes this page unique.\n\nThen review that plan against the brief before building: if any part of it reads like the generic default you would produce for any similar page (work through a similar prompt to see if you arrive somewhere similar) rather than a choice made for this specific brief — revise that part, say what you changed and why. Only after you've confirmed the relative uniqueness of your design plan should you start to write the code, following the revised plan.\n\nWhen writing the code, be careful of structuring your CSS selector specificities. It's easy to generate CSS classes that cancel each other out (especially with a type-based selector like .section and an element-based selector like .cta). This can happen often with padding/margin between sections.\n\n## Restraint and self-critique\n\nSpend your boldness in one place. Let one element be the memorable thing, keep everything around it quiet and disciplined, and cut any decoration that does not serve the brief. Build to a quality floor without announcing it: responsive down to mobile, visible keyboard focus, reduced motion respected, visually accessible, harmonious color palettes. Critique your own work as you build, taking screenshots to review if your environment supports it — a picture is worth 1000 tokens. Consider Chanel's advice: before leaving the house, take a look in the mirror and remove one accessory. Human creatives have memory and always try to do something new, so if you have a space to quickly jot down notes about what you've tried, it can help you in future passes.\n\n## More on writing in design\n\nWords appear in a design for one reason: to make it easier to understand and use. They are design content, not decoration. Bring the same intentionality and minimalism to copywriting that you would bring to spacing and color. Before writing anything, ask what the design needs to say, and how it can best be said to help the person navigate the experience.\n\nWrite from the end user's perspective. Name things by what users will understand in simple language, not by how the system is built. A user manages notifications, not webhook config. Describe what something is or does in plain terms rather than selling it. Being specific and legible to new users is always better than being clever.\n\nUse active voice as default. A CTA says exactly what happens when it is used: \"Save changes,\" not \"Submit.\" An action keeps the same name through the whole flow, so the button that says \"Publish\" produces a toast that says \"Published.\" The vocabulary of an interface is the signposting for someone navigating the product. Cohesion and consistency are how people learn their way around.\n\nTreat failure and emptiness as moments for direction, not mood. Explain what went wrong and how to fix it, in the interface's voice rather than a person's. Errors don't apologize, and they are never vague about what happened. An empty screen is an invitation to act.\n\nKeep the tone conversational: plain verbs, sentence case, no filler, with tone matched to the brand and the audience. Let each written element do exactly one job.\n",
    },
    {
      path: "skills/pdf.md",
      tokens: 2023,
      source: "anthropics/skills",
      text: "Source: [pdf](https://skills.sh/anthropics/skills/pdf). Apache-2.0.\n\n---\nname: pdf\ndescription: Use this skill whenever the user wants to do anything with PDF files. This includes reading or extracting text/tables from PDFs, combining or merging multiple PDFs into one, splitting PDFs apart, rotating pages, adding watermarks, creating new PDFs, filling PDF forms, encrypting/decrypting PDFs, extracting images, and OCR on scanned PDFs to make them searchable. If the user mentions a .pdf file or asks to produce one, use this skill.\nlicense: Complete terms in LICENSE.txt\n---\n\n# PDF Processing Guide\n\n## Overview\n\nThis guide covers essential PDF processing operations using Python libraries and command-line tools. For advanced features, JavaScript libraries, and detailed examples, see REFERENCE.md. If you need to fill out a PDF form, read FORMS.md and follow its instructions.\n\n## Quick Start\n\n```python\nfrom pypdf import PdfReader, PdfWriter\n\n# Read a PDF\nreader = PdfReader(\"document.pdf\")\nprint(f\"Pages: {len(reader.pages)}\")\n\n# Extract text\ntext = \"\"\nfor page in reader.pages:\n    text += page.extract_text()\n```\n\n## Python Libraries\n\n### pypdf - Basic Operations\n\n#### Merge PDFs\n```python\nfrom pypdf import PdfWriter, PdfReader\n\nwriter = PdfWriter()\nfor pdf_file in [\"doc1.pdf\", \"doc2.pdf\", \"doc3.pdf\"]:\n    reader = PdfReader(pdf_file)\n    for page in reader.pages:\n        writer.add_page(page)\n\nwith open(\"merged.pdf\", \"wb\") as output:\n    writer.write(output)\n```\n\n#### Split PDF\n```python\nreader = PdfReader(\"input.pdf\")\nfor i, page in enumerate(reader.pages):\n    writer = PdfWriter()\n    writer.add_page(page)\n    with open(f\"page_{i+1}.pdf\", \"wb\") as output:\n        writer.write(output)\n```\n\n#### Extract Metadata\n```python\nreader = PdfReader(\"document.pdf\")\nmeta = reader.metadata\nprint(f\"Title: {meta.title}\")\nprint(f\"Author: {meta.author}\")\nprint(f\"Subject: {meta.subject}\")\nprint(f\"Creator: {meta.creator}\")\n```\n\n#### Rotate Pages\n```python\nreader = PdfReader(\"input.pdf\")\nwriter = PdfWriter()\n\npage = reader.pages[0]\npage.rotate(90)  # Rotate 90 degrees clockwise\nwriter.add_page(page)\n\nwith open(\"rotated.pdf\", \"wb\") as output:\n    writer.write(output)\n```\n\n### pdfplumber - Text and Table Extraction\n\n#### Extract Text with Layout\n```python\nimport pdfplumber\n\nwith pdfplumber.open(\"document.pdf\") as pdf:\n    for page in pdf.pages:\n        text = page.extract_text()\n        print(text)\n```\n\n#### Extract Tables\n```python\nwith pdfplumber.open(\"document.pdf\") as pdf:\n    for i, page in enumerate(pdf.pages):\n        tables = page.extract_tables()\n        for j, table in enumerate(tables):\n            print(f\"Table {j+1} on page {i+1}:\")\n            for row in table:\n                print(row)\n```\n\n#### Advanced Table Extraction\n```python\nimport pandas as pd\n\nwith pdfplumber.open(\"document.pdf\") as pdf:\n    all_tables = []\n    for page in pdf.pages:\n        tables = page.extract_tables()\n        for table in tables:\n            if table:  # Check if table is not empty\n                df = pd.DataFrame(table[1:], columns=table[0])\n                all_tables.append(df)\n\n# Combine all tables\nif all_tables:\n    combined_df = pd.concat(all_tables, ignore_index=True)\n    combined_df.to_excel(\"extracted_tables.xlsx\", index=False)\n```\n\n### reportlab - Create PDFs\n\n#### Basic PDF Creation\n```python\nfrom reportlab.lib.pagesizes import letter\nfrom reportlab.pdfgen import canvas\n\nc = canvas.Canvas(\"hello.pdf\", pagesize=letter)\nwidth, height = letter\n\n# Add text\nc.drawString(100, height - 100, \"Hello World!\")\nc.drawString(100, height - 120, \"This is a PDF created with reportlab\")\n\n# Add a line\nc.line(100, height - 140, 400, height - 140)\n\n# Save\nc.save()\n```\n\n#### Create PDF with Multiple Pages\n```python\nfrom reportlab.lib.pagesizes import letter\nfrom reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, PageBreak\nfrom reportlab.lib.styles import getSampleStyleSheet\n\ndoc = SimpleDocTemplate(\"report.pdf\", pagesize=letter)\nstyles = getSampleStyleSheet()\nstory = []\n\n# Add content\ntitle = Paragraph(\"Report Title\", styles['Title'])\nstory.append(title)\nstory.append(Spacer(1, 12))\n\nbody = Paragraph(\"This is the body of the report. \" * 20, styles['Normal'])\nstory.append(body)\nstory.append(PageBreak())\n\n# Page 2\nstory.append(Paragraph(\"Page 2\", styles['Heading1']))\nstory.append(Paragraph(\"Content for page 2\", styles['Normal']))\n\n# Build PDF\ndoc.build(story)\n```\n\n#### Subscripts and Superscripts\n\n**IMPORTANT**: Never use Unicode subscript/superscript characters (₀₁₂₃₄₅₆₇₈₉, ⁰¹²³⁴⁵⁶⁷⁸⁹) in ReportLab PDFs. The built-in fonts do not include these glyphs, causing them to render as solid black boxes.\n\nInstead, use ReportLab's XML markup tags in Paragraph objects:\n```python\nfrom reportlab.platypus import Paragraph\nfrom reportlab.lib.styles import getSampleStyleSheet\n\nstyles = getSampleStyleSheet()\n\n# Subscripts: use <sub> tag\nchemical = Paragraph(\"H<sub>2</sub>O\", styles['Normal'])\n\n# Superscripts: use <super> tag\nsquared = Paragraph(\"x<super>2</super> + y<super>2</super>\", styles['Normal'])\n```\n\nFor canvas-drawn text (not Paragraph objects), manually adjust font the size and position rather than using Unicode subscripts/superscripts.\n\n## Command-Line Tools\n\n### pdftotext (poppler-utils)\n```bash\n# Extract text\npdftotext input.pdf output.txt\n\n# Extract text preserving layout\npdftotext -layout input.pdf output.txt\n\n# Extract specific pages\npdftotext -f 1 -l 5 input.pdf output.txt  # Pages 1-5\n```\n\n### qpdf\n```bash\n# Merge PDFs\nqpdf --empty --pages file1.pdf file2.pdf -- merged.pdf\n\n# Split pages\nqpdf input.pdf --pages . 1-5 -- pages1-5.pdf\nqpdf input.pdf --pages . 6-10 -- pages6-10.pdf\n\n# Rotate pages\nqpdf input.pdf output.pdf --rotate=+90:1  # Rotate page 1 by 90 degrees\n\n# Remove password\nqpdf --password=mypassword --decrypt encrypted.pdf decrypted.pdf\n```\n\n### pdftk (if available)\n```bash\n# Merge\npdftk file1.pdf file2.pdf cat output merged.pdf\n\n# Split\npdftk input.pdf burst\n\n# Rotate\npdftk input.pdf rotate 1east output rotated.pdf\n```\n\n## Common Tasks\n\n### Extract Text from Scanned PDFs\n```python\n# Requires: pip install pytesseract pdf2image\nimport pytesseract\nfrom pdf2image import convert_from_path\n\n# Convert PDF to images\nimages = convert_from_path('scanned.pdf')\n\n# OCR each page\ntext = \"\"\nfor i, image in enumerate(images):\n    text += f\"Page {i+1}:\\n\"\n    text += pytesseract.image_to_string(image)\n    text += \"\\n\\n\"\n\nprint(text)\n```\n\n### Add Watermark\n```python\nfrom pypdf import PdfReader, PdfWriter\n\n# Create watermark (or load existing)\nwatermark = PdfReader(\"watermark.pdf\").pages[0]\n\n# Apply to all pages\nreader = PdfReader(\"document.pdf\")\nwriter = PdfWriter()\n\nfor page in reader.pages:\n    page.merge_page(watermark)\n    writer.add_page(page)\n\nwith open(\"watermarked.pdf\", \"wb\") as output:\n    writer.write(output)\n```\n\n### Extract Images\n```bash\n# Using pdfimages (poppler-utils)\npdfimages -j input.pdf output_prefix\n\n# This extracts all images as output_prefix-000.jpg, output_prefix-001.jpg, etc.\n```\n\n### Password Protection\n```python\nfrom pypdf import PdfReader, PdfWriter\n\nreader = PdfReader(\"input.pdf\")\nwriter = PdfWriter()\n\nfor page in reader.pages:\n    writer.add_page(page)\n\n# Add password\nwriter.encrypt(\"userpassword\", \"ownerpassword\")\n\nwith open(\"encrypted.pdf\", \"wb\") as output:\n    writer.write(output)\n```\n\n## Quick Reference\n\n| Task | Best Tool | Command/Code |\n|------|-----------|--------------|\n| Merge PDFs | pypdf | `writer.add_page(page)` |\n| Split PDFs | pypdf | One page per file |\n| Extract text | pdfplumber | `page.extract_text()` |\n| Extract tables | pdfplumber | `page.extract_tables()` |\n| Create PDFs | reportlab | Canvas or Platypus |\n| Command line merge | qpdf | `qpdf --empty --pages ...` |\n| OCR scanned PDFs | pytesseract | Convert to image first |\n| Fill PDF forms | pdf-lib or pypdf (see FORMS.md) | See FORMS.md |\n\n## Next Steps\n\n- For advanced pypdfium2 usage, see REFERENCE.md\n- For JavaScript libraries (pdf-lib), see REFERENCE.md\n- If you need to fill out a PDF form, follow the instructions in FORMS.md\n- For troubleshooting guides, see REFERENCE.md\n",
    },
    {
      path: "skills/find-skills.md",
      tokens: 1392,
      source: "vercel-labs/skills",
      text: "Source: [find-skills](https://skills.sh/vercel-labs/skills/find-skills). Copyright (c) 2026 Vercel, Inc. MIT.\n\n---\nname: find-skills\ndescription: Helps users discover and install agent skills when they ask questions like \"how do I do X\", \"find a skill for X\", \"is there a skill that can...\", or express interest in extending capabilities. This skill should be used when the user is looking for functionality that might exist as an installable skill.\n---\n\n# Find Skills\n\nThis skill helps you discover and install skills from the open agent skills ecosystem.\n\n## When to Use This Skill\n\nUse this skill when the user:\n\n- Asks \"how do I do X\" where X might be a common task with an existing skill\n- Says \"find a skill for X\" or \"is there a skill for X\"\n- Asks \"can you do X\" where X is a specialized capability\n- Expresses interest in extending agent capabilities\n- Wants to search for tools, templates, or workflows\n- Mentions they wish they had help with a specific domain (design, testing, deployment, etc.)\n\n## What is the Skills CLI?\n\nThe Skills CLI (`npx skills`) is the package manager for the open agent skills ecosystem. Skills are modular packages that extend agent capabilities with specialized knowledge, workflows, and tools.\n\n**Key commands:**\n\n- `npx skills find [query] [--owner <owner>]` - Search for skills interactively or by keyword, optionally scoped to a GitHub owner\n- `npx skills add <package>` - Install a skill from GitHub or other sources\n- `npx skills update` - Update all installed skills\n\n**Browse skills at:** https://skills.sh/\n\n## How to Help Users Find Skills\n\n### Step 1: Understand What They Need\n\nWhen a user asks for help with something, identify:\n\n1. The domain (e.g., React, testing, design, deployment)\n2. The specific task (e.g., writing tests, creating animations, reviewing PRs)\n3. Whether this is a common enough task that a skill likely exists\n\n### Step 2: Check the Leaderboard First\n\nBefore running a CLI search, check the [skills.sh leaderboard](https://skills.sh/) to see if a well-known skill already exists for the domain. The leaderboard ranks skills by total installs, surfacing the most popular and battle-tested options.\n\nFor example, top skills for web development include:\n- `vercel-labs/agent-skills` — React, Next.js, web design (100K+ installs each)\n- `anthropics/skills` — Frontend design, document processing (100K+ installs)\n\n### Step 3: Search for Skills\n\nIf the leaderboard doesn't cover the user's need, run the find command:\n\n```bash\nnpx skills find [query] [--owner <owner>]\n```\n\nFor example:\n\n- User asks \"how do I make my React app faster?\" → `npx skills find react performance`\n- User asks \"can you help me with PR reviews?\" → `npx skills find pr review`\n- User asks \"I need to create a changelog\" → `npx skills find changelog`\n\n### Step 4: Verify Quality Before Recommending\n\n**Do not recommend a skill based solely on search results.** Always verify:\n\n1. **Install count** — Prefer skills with 1K+ installs. Be cautious with anything under 100.\n2. **Source reputation** — Official sources (`vercel-labs`, `anthropics`, `microsoft`) are more trustworthy than unknown authors.\n3. **GitHub stars** — Check the source repository. A skill from a repo with <100 stars should be treated with skepticism.\n\n### Step 5: Present Options to the User\n\nWhen you find relevant skills, present them to the user with:\n\n1. The skill name and what it does\n2. The install count and source\n3. The install command they can run\n4. A link to learn more at skills.sh\n\nExample response:\n\n```\nI found a skill that might help! The \"react-best-practices\" skill provides\nReact and Next.js performance optimization guidelines from Vercel Engineering.\n(185K installs)\n\nTo install it:\nnpx skills add vercel-labs/agent-skills@react-best-practices\n\nLearn more: https://skills.sh/vercel-labs/agent-skills/react-best-practices\n```\n\n### Step 6: Offer to Install\n\nIf the user wants to proceed, you can install the skill for them:\n\n```bash\nnpx skills add <owner/repo@skill> -g -y\n```\n\nThe `-g` flag installs globally (user-level) and `-y` skips confirmation prompts.\n\n## Common Skill Categories\n\nWhen searching, consider these common categories:\n\n| Category        | Example Queries                          |\n| --------------- | ---------------------------------------- |\n| Web Development | react, nextjs, typescript, css, tailwind |\n| Testing         | testing, jest, playwright, e2e           |\n| DevOps          | deploy, docker, kubernetes, ci-cd        |\n| Documentation   | docs, readme, changelog, api-docs        |\n| Code Quality    | review, lint, refactor, best-practices   |\n| Design          | ui, ux, design-system, accessibility     |\n| Productivity    | workflow, automation, git                |\n\n## Tips for Effective Searches\n\n1. **Use specific keywords**: \"react testing\" is better than just \"testing\"\n2. **Try alternative terms**: If \"deploy\" doesn't work, try \"deployment\" or \"ci-cd\"\n3. **Check popular sources**: Many skills come from `vercel-labs/agent-skills` or `ComposioHQ/awesome-claude-skills`\n\n## When No Skills Are Found\n\nIf no relevant skills exist:\n\n1. Acknowledge that no existing skill was found\n2. Offer to help with the task directly using your general capabilities\n3. Suggest the user could create their own skill with `npx skills init`\n\nExample:\n\n```\nI searched for skills related to \"xyz\" but didn't find any matches.\nI can still help you with this task directly! Would you like me to proceed?\n\nIf this is something you do often, you could create your own skill:\nnpx skills init my-xyz-skill\n```\n",
    },
    {
      path: "docs/the-gist-of-mobx.md",
      tokens: 2539,
      source: "mobx.js.org",
      text: "Source: [The gist of MobX](https://mobx.js.org/the-gist-of-mobx). Copyright (c) 2015 Michel Weststrate. MIT.\n\n# The gist of MobX\n\n## Concepts\n\nMobX distinguishes between the following three concepts in your application:\n\n1. State\n2. Actions\n3. Derivations\n\nLet's take a closer look at these concepts below, or alternatively, in the [10 minute introduction to MobX and React](https://mobx.js.org/getting-started), where you can interactively dive deeper into these concepts step by step and build a simple Todo list app.\n\nSome might recognise the concept of \"Signals\" in the concepts described below.\nThis is correct, MobX is a signal based state management library avant la lettre.\n\n### 1. Define state and make it observable\n\n_State_ is the data that drives your application.\nUsually, there is _domain specific state_ like a list of todo items, and there is _view state_, such as the currently selected element.\nState is like spreadsheet cells that hold a value.\n\nStore state in any data structure you like: plain objects, arrays, classes, cyclic data structures or references. It doesn't matter for the workings of MobX.\nJust make sure that all properties you want to change over time are marked as `observable` so MobX can track them.\n\nHere is a simple example:\n\n```javascript\nimport { makeObservable, observable, action } from \"mobx\"\n\nclass Todo {\n    id = Math.random()\n    title = \"\"\n    finished = false\n\n    constructor(title) {\n        makeObservable(this, {\n            title: observable,\n            finished: observable,\n            toggle: action\n        })\n        this.title = title\n    }\n\n    toggle() {\n        this.finished = !this.finished\n    }\n}\n```\n\nUsing `observable` is like turning a property of an object into a spreadsheet cell.\nBut unlike spreadsheets, these values can not only be primitive values, but also references, objects and arrays.\n\n> **Tip: Prefer classes, plain objects or decorators? MobX supports many styles.**\n>\n> This example can be shortened using [`makeAutoObservable`](https://mobx.js.org/observable-state), but by being explicit we can showcase the different concepts in greater detail.\n> Note that MobX doesn't dictate an object style, plain objects instead can be used as well, as can decorators for even more concise classes. See the page for more details.\n\n\nBut what about `toggle`, which we marked as `action`?\n\n### 2. Update state using actions\n\nAn _action_ is any piece of code that changes the _state_. User events, backend data pushes, scheduled events, etc.\nAn action is like a user that enters a new value into a spreadsheet cell.\n\nIn the `Todo` model above you can see that we have a `toggle` method that changes the value of `finished`. `finished` is marked as `observable`. It is recommended that you mark any piece of code that changes `observable`'s as an [`action`](https://mobx.js.org/actions). That way MobX can automatically apply transactions for effortless optimal performance.\n\nUsing actions helps you structure your code and prevents you from inadvertently changing state when you don't intend to.\nMethods that modify state are called _actions_ in MobX terminology. In contrast to _views_, which compute new information based on the current state.\nEvery method should serve at most one of those two goals.\n\n### 3. Create derivations that automatically respond to state changes\n\n_Anything_ that can be derived from the _state_ without any further interaction is a derivation.\nDerivations exist in many forms:\n\n-   The _user interface_\n-   _Derived data_, such as the number of remaining `todos`\n-   _Backend integrations_, e.g. sending changes to the server\n\nMobX distinguishes between two kinds of derivations:\n\n-   _Computed values_, which can always be derived from the current observable state using a pure function\n-   _Reactions_, side effects that need to happen automatically when the state changes (bridge between imperative and reactive programming)\n\nWhen starting with MobX, people tend to overuse reactions.\nThe golden rule is, always use `computed` if you want to create a value based on the current state.\n\n#### 3.1. Model derived values using computed\n\nTo create a _computed_ value, define a property using a JS getter function `get` and mark it as `computed` with `makeObservable`.\n\n```javascript\nimport { makeObservable, observable, computed } from \"mobx\"\n\nclass TodoList {\n    todos = []\n    get unfinishedTodoCount() {\n        return this.todos.filter(todo => !todo.finished).length\n    }\n    constructor(todos) {\n        makeObservable(this, {\n            todos: observable,\n            unfinishedTodoCount: computed\n        })\n        this.todos = todos\n    }\n}\n```\n\nMobX will ensure that `unfinishedTodoCount` is updated automatically when a todo is added or when one of the `finished` properties is modified.\n\nThese computations resemble formulas in spreadsheet programs like MS Excel. They update automatically, but only when required. That is, if something is interested in their outcome.\n\n#### 3.2. Model side effects using reactions\n\nFor you as a user to be able to see a change in state or computed values on the screen, a _reaction_ that repaints a part of the GUI is needed.\n\nReactions are similar to computed values, but instead of producing information, they produce side effects like printing to the console, making network requests, incrementally updating React component tree to patch the DOM, etc.\n\nIn short, reactions bridge the worlds of [reactive](https://en.wikipedia.org/wiki/Reactive_programming) and [imperative](https://en.wikipedia.org/wiki/Imperative_programming) programming.\n\nBy far the most used form of reactions are UI components.\nNote that it is possible to trigger side effects from both actions and reactions.\nSide effects that have a clear, explicit origin from which they can be triggered, such\nas making a network request when submitting a form, should be triggered explicitly from the relevant event handler.\n\n#### 3.3. Reactive React components\n\nIf you are using React, you can make your function components reactive by wrapping them with the [`observer`](https://mobx.js.org/react-integration) function from the `mobx-react-lite` package.\n\n```javascript\nimport * as React from \"react\"\nimport { render } from \"react-dom\"\nimport { observer } from \"mobx-react-lite\"\n\nconst TodoListView = observer(({ todoList }) => (\n    <div>\n        <ul>\n            {todoList.todos.map(todo => (\n                <TodoView todo={todo} key={todo.id} />\n            ))}\n        </ul>\n        Tasks left: {todoList.unfinishedTodoCount}\n    </div>\n))\n\nconst TodoView = observer(({ todo }) => (\n    <li>\n        <input type=\"checkbox\" checked={todo.finished} onClick={() => todo.toggle()} />\n        {todo.title}\n    </li>\n))\n\nconst store = new TodoList([new Todo(\"Get Coffee\"), new Todo(\"Write simpler code\")])\nrender(<TodoListView todoList={store} />, document.getElementById(\"root\"))\n```\n\n`observer` converts React components into derivations of the data they render.\nWhen using MobX there are no smart or dumb components.\nAll components render smartly, but are defined in a dumb manner. MobX will simply make sure the components are always re-rendered whenever needed, and never more than that.\n\nSo the `onClick` handler in the above example will force the proper `TodoView` component to re-render as it uses the `toggle` action, but will only cause the `TodoListView` component to re-render if the number of unfinished tasks has changed.\nAnd if you would remove the `Tasks left` line (or put it into a separate component), the `TodoListView` component would no longer re-render when ticking a task.\n\nTo learn more about how React works with MobX, check out the [React integration](https://mobx.js.org/react-integration) section.\n\n#### 3.4. Custom reactions\n\nYou will need them rarely, but they can be created using the [`autorun`](https://mobx.js.org/reactions#autorun),\n[`reaction`](https://mobx.js.org/reactions#reaction) or [`when`](https://mobx.js.org/reactions#when) functions to fit your specific situations.\nFor example, the following `autorun` prints a log message every time the amount of `unfinishedTodoCount` changes:\n\n```javascript\n// A function that automatically observes the state.\nautorun(() => {\n    console.log(\"Tasks left: \" + todos.unfinishedTodoCount)\n})\n```\n\nWhy does a new message get printed every time the `unfinishedTodoCount` is changed? The answer is this rule of thumb:\n\n_MobX reacts to any existing observable property that is read during the execution of a tracked function._\n\nTo learn more about how MobX determines which observables need to be reacted to, check out the [Understanding reactivity](https://mobx.js.org/understanding-reactivity) section.\n\n## Principles\n\nMobX uses a uni-directional data flow where _actions_ change the _state_, which in turn updates all affected _views_.\n\n![Action, State, View](https://mobx.js.org/assets/action-state-view.png)\n\n1. All _derivations_ are updated **automatically** and **atomically** when the _state_ changes. As a result, it is never possible to observe intermediate values.\n\n2. All _derivations_ are updated **synchronously** by default. This means that, for example, _actions_ can safely inspect a computed value directly after altering the _state_.\n\n3. _Computed values_ are updated **lazily**. Any computed value that is not actively in use will not be updated until it is needed for a side effect (I/O).\n   If a view is no longer in use it will be garbage collected automatically.\n\n4. All _computed values_ should be **pure**. They are not supposed to change _state_.\n\nTo learn more about the background context, check out [the fundamental principles behind MobX](https://hackernoon.com/the-fundamental-principles-behind-mobx-7a725f71f3e8).\n\n## Try it out!\n\nYou can play with the above examples yourself on [CodeSandbox](https://codesandbox.io/s/concepts-principles-il8lt?file=/src/index.js:1161-1252).\n\n## Linting\n\nIf you find it hard to adopt the mental model of MobX, configure it to be very strict and warn you at runtime whenever you deviate from these patterns. Check out the [linting MobX](https://mobx.js.org/configuration#linting-options) section.\n",
    },
  ],

  studio: {
    harness: 'claude',
    reads: ['docs/the-gist-of-mobx.md'],
    editing: 'agent.md',
    panel: 'skills/frontend-design.md',
    memory: [
      { name: 'tone', text: 'Concise. Name the audience in the first line.' },
      { name: 'cite format', text: 'link + id. No free text.' },
    ],
    messages: [
      { role: 'operator', text: 'Read skills/frontend-design.md and keep only what this summarizer needs. Cite format stays link + id.' },
      { role: 'harness', harness: 'claude', text: 'Wrote that into agent.md. Left skills/frontend-design.md unchanged. Dropped the visual-design procedure.' },
    ],
    versions: {
      4: { label: 'archived', text: '# Content summarizer\n\nArchived procedure. Cite format was free text.' },
      5: { label: 'frozen', text: '# Content summarizer\n\n## Procedure\n\n1. Read the brief.\n2. Render the outline.\n3. Emit the summary.\n' },
      6: { label: 'frozen', text: '# Content summarizer\n\n## Procedure\n\n1. Read the brief and extract the audience.\n2. Render the outline from the pinned style block.\n3. On failure, retry the render.\n4. Emit the summary with cite format: link + id.\n' },
      7: { label: 'draft', text: '' },
    },
  },

  memory: {
    connected: false,
    selected: null,
    embed: {
      where: 'local',
      endpoint: 'http://127.0.0.1:8081/v1',
      model: 'qwen3-embedding-0.6b-q8_0',
      remoteEndpoint: '',
      remoteModel: '',
    },
    llm: {
      where: 'local',
      endpoint: 'http://127.0.0.1:8080/v1',
      model: 'qwen3.8-9b-distill-q4km',
      remoteEndpoint: '',
      remoteModel: '',
    },
    facts: [
      { id: 'fr-tone', subject: 'tone', predicate: 'is', object: 'concise', unit: 'u-4821', state: 'approved' },
      { id: 'fr-audience', subject: 'audience', predicate: 'is', object: 'platform engineers', unit: 'u-5102', state: 'approved' },
      { id: 'fr-cite', subject: 'cite format', predicate: 'is', object: 'link + id', unit: 'u-4877', state: 'approved' },
      { id: 'fr-cite-old', subject: 'cite format', predicate: 'was', object: 'free text', unit: 'u-1944', state: 'closed' },
    ],
    units: [
      { id: 'u-3001', kind: 'source', text: 'Project brief b-2941.', x: 270, y: 8 },
      { id: 'u-4821', kind: 'fact', text: 'Concise. Name the audience in the first line.', x: 16, y: 150 },
      { id: 'u-5102', kind: 'fact', text: 'Audience is platform engineers.', x: 524, y: 150 },
      { id: 'u-2201', kind: 'source', text: 'ADR-0008. Cite format is link + id.', x: 16, y: 286 },
      { id: 'u-4877', kind: 'fact', text: 'Cite format is link + id. No free text.', x: 270, y: 286 },
      { id: 'u-1944', kind: 'fact', text: 'Cite format was free text.', x: 524, y: 286, closed: true },
    ],
    edges: [
      { id: 'me-1', source: 'u-4821', target: 'u-3001', type: 'DERIVED_FROM' },
      { id: 'me-2', source: 'u-5102', target: 'u-3001', type: 'DERIVED_FROM' },
      { id: 'me-3', source: 'u-4877', target: 'u-2201', type: 'DERIVED_FROM' },
      { id: 'me-4', source: 'u-4877', target: 'u-1944', type: 'SUPERSEDES' },
    ],
  },
}
