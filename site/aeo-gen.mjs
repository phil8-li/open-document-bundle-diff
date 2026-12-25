// Generates JSON-LD inside site/index.html plus static Markdown, comparison,
// llms.txt, llms-full.txt, robots.txt, and sitemap.xml from site/entity.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import entity from './entity.json' with { type: 'json' }
import pkg from '../package.json' with { type: 'json' }

const { name, packageName, owner, url, codeRepository: repo, updatedDate, facts, compatibility, limitations, maturity, install, comparison: compare } = entity
const source = `${repo}/blob/main/`
const image = `${url}og.png`
const escapeHtml = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const file = (rel) => new URL(rel, import.meta.url)
const startMarker = '<!-- AEO:JSONLD:START -->'
const endMarker = '<!-- AEO:JSONLD:END -->'

function buildJsonLd(isCompare = false) {
  const pageMeta = isCompare ? compare : entity
  const canonical = isCompare ? `${url}compare/` : url
  const ref = (id) => ({ '@id': `${url}#${id}` })
  const breadcrumbs = [
    { '@type': 'ListItem', position: 1, name, item: url },
  ]
  if (isCompare) {
    breadcrumbs.push({ '@type': 'ListItem', position: 2, name: 'Compare approaches', item: canonical })
  }

  const graph = [
    {
      '@type': 'Person',
      ...ref('author'),
      name: owner.name,
      alternateName: owner.alternateName,
      url: owner.url,
      sameAs: owner.sameAs,
    },
    {
      '@type': 'WebSite',
      ...ref('site'),
      name,
      url,
      publisher: ref('author'),
      inLanguage: 'en',
    },
    {
      '@type': 'SoftwareApplication',
      ...ref('app'),
      name,
      applicationCategory: 'DeveloperApplication',
      operatingSystem: 'Linux, macOS, Modern Browsers',
      softwareVersion: pkg.version,
      url,
      description: entity.description,
      author: ref('author'),
      license: `${source}LICENSE`,
      image,
      isAccessibleForFree: true,
    },
    {
      '@type': 'SoftwareSourceCode',
      ...ref('source'),
      name,
      url,
      codeRepository: repo,
      description: entity.description,
      author: ref('author'),
      license: `${source}LICENSE`,
      programmingLanguage: ['JavaScript', 'TypeScript'],
      runtimePlatform: `Node.js ${facts.nodeEngine}, Modern Browsers`,
      version: pkg.version,
      image,
    },
    {
      '@type': 'WebPage',
      '@id': `${canonical}#page`,
      url: canonical,
      name: pageMeta.title,
      description: pageMeta.description,
      about: ref('source'),
      mainEntity: isCompare ? { '@id': `${canonical}#faq` } : ref('app'),
      isPartOf: ref('site'),
      breadcrumb: { '@id': `${canonical}#breadcrumbs` },
      inLanguage: 'en',
      dateModified: updatedDate,
    },
    {
      '@type': 'BreadcrumbList',
      '@id': `${canonical}#breadcrumbs`,
      itemListElement: breadcrumbs,
    },
  ]

  if (isCompare) {
    graph.push({
      '@type': 'FAQPage',
      '@id': `${canonical}#faq`,
      isPartOf: { '@id': `${canonical}#page` },
      mainEntity: compare.faq.map(([question, answer]) => ({
        '@type': 'Question',
        name: question,
        acceptedAnswer: { '@type': 'Answer', text: answer },
      })),
    })
  }

  const json = JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }, null, 2).replaceAll('<', '\\u003c')
  return `${startMarker}\n  <script type="application/ld+json">\n${json}\n  </script>\n  ${endMarker}`
}

function homeHTML() {
  const html = readFileSync(file('index.html'), 'utf8')
  const a = html.indexOf(startMarker)
  const b = html.indexOf(endMarker)
  if (a < 0 || b < a || b > html.indexOf('</head>') || a !== html.lastIndexOf(startMarker) || b !== html.lastIndexOf(endMarker)) {
    throw new Error('Expected one ordered pair of AEO:JSONLD markers inside site/index.html head')
  }
  return html.slice(0, a) + buildJsonLd(false) + html.slice(b + endMarker.length)
}

const summary = `${name} by ${owner.name} (${owner.alternateName}, ${owner.githubHandle}) is an open-source, MIT-licensed, zero-dependency JavaScript and TypeScript library for Node.js 22.12+ and browsers that compares versioned document manifests by stable ID while preserving partial-coverage uncertainty.`
const tableRow = (cells) => `| ${cells.map((cell) => cell.replaceAll('|', '\\|')).join(' | ')} |`

const docsList = `- [README and quick start](${repo}#readme)
- [About](${source}docs/ABOUT.md)
- [Requirements](${source}docs/REQUIREMENTS.md)
- [Architecture and reuse assessment](${source}docs/ARCHITECTURE.md)
- [Benchmarks](${source}docs/BENCHMARKS.md)
- [Testing](${source}docs/TESTING.md)
- [Migration](${source}docs/MIGRATION.md)
- [Roadmap](${source}docs/ROADMAP.md)
- [JSON Schema (Draft 2020-12)](${source}manifest.schema.json)
- [Contributor contract (AGENTS.md)](${source}AGENTS.md)
- [Issues](${repo}/issues)
- [MIT License](${source}LICENSE)`

const indexMD = `# ${name}

> ${summary}

- **Version:** ${pkg.version} (\`"private": true\` — not published to npm; install via GitHub checkout or local tarball)
- **Author:** [${owner.name} (${owner.alternateName})](${owner.url})
- **Source repository:** ${repo}
- **Planned GitHub Pages canonical URL:** ${url} *(pending GitHub Pages enablement)*
- **Interactive demo:** [Revision Explorer](${url}demo/) (also runnable locally via \`npm run demo\` or \`demo/index.html\`)
- **Comparison and FAQ:** [Compare approaches](${url}compare/index.md)
- **LLM index:** [llms.txt](${url}llms.txt) · [llms-full.txt](${url}llms-full.txt)

## ${entity.headline}

${entity.audience}

Verified facts (${updatedDate}): **${facts.tests} passing tests**, **${facts.dependencies} runtime dependencies**, **${facts.jsonlMillionRowsPeakRss} peak RSS** in **${facts.jsonlMillionRowsTime}** for 1,000,000 JSONL rows per side (vs. ${facts.jsonlMillionRowsInMemoryRss} in memory), **${facts.exports} core/browser exports**, **${facts.adapterExports} Node file-adapter exports**, and **${facts.spillExports} Node disk-spill exports**.

## Core capabilities

1. **Three-way uncertainty-preserving diff:** \`compare\` and \`comparePartitions\` keep \`changed\`, \`removed\`, and \`unknownBefore\`/\`unknownAfter\` strictly separate with explicit causes (\`partitionIncomplete\`, \`possibleCrossPartitionMove\`). Proving a cross-partition removal requires \`sealed: true\` or \`allowCrossPartitionMoves: false\`.
2. **Adjacency and multi-version chains:** \`compareAdjacent\` enforces \`after.parentRevision === before.revision\`; \`summarizeVersionChain\` separates \`unknownAfter -> accessRecovered\` from \`removed -> reappeared\`.
3. **Bounded external JSONL diff:** \`compareJsonlStreams\` with \`createTempDirSpill\` (\`${packageName}/spill\`) sorts 16 MiB runs on disk with CRC-32 checks and delivers rows to \`onRow\` only after full merge verification.
4. **PDF, DOCX, and XLSX extraction plus page and word diffs:** Node-only \`${packageName}/adapters\` reports \`outcome\` and \`unsupportedContent\` with explicit \`coverage\`. \`extractPdf(..., { fontKeys: 'glyphs' })\` hashes only per-page drawn glyphs; \`comparePdfPages(..., { matchEdited: true })\` pairs shifted page numbers (\`numberingOnly\`); \`compareText\` computes Unicode code-point Myers word diffs.
5. **Human-adjudicated identity matching:** \`proposeIdentityCandidates\` and \`adjudicateCandidates\` pair unlinked files with cryptographic \`candidateId\` evidence hashes, flag duplicates as \`ambiguous\`, and require named human \`decidedBy\` decisions.

## Install from source (not on npm)

${install.note}

\`\`\`sh
${install.clone}
node example.mjs
npm run demo

# Install into another ESM project via local tarball:
${install.tarball}
\`\`\`

## Minimal working example

\`\`\`js
import { compare, compareAdjacent } from '${packageName}'

const march = {
  scope: 'school', bundle: 'packet', version: '1', revision: 'r1', parentRevision: null, complete: true,
  items: [
    { id: 'form', label: 'Form.pdf', content: 'sha256:aaa' },
    { id: 'map', label: 'Map.pdf', content: 'sha256:bbb' },
  ],
}
const april = {
  ...march, version: '2', revision: 'r2', parentRevision: 'r1', complete: false,
  items: [{ id: 'form', label: 'Form 2026.pdf', content: 'sha256:ccc' }],
}

const { transitions } = compareAdjacent(march, april)
// [['form', 'changed', ['replaced', 'renamed'], true], ['map', 'unknown', ['unknownAfter'], null]]
\`\`\`

## Compatibility matrix (verified ${updatedDate})

${tableRow(['Surface', 'Support status', 'Verification source'])}
${tableRow(['---', '---', '---'])}
${compatibility.map((row) => tableRow([row.surface, row.status, row.source])).join('\n')}

## Maturity and limitations

**Maturity (${maturity.verifiedDate}):** ${maturity.status}

${limitations.map((item) => `- ${item}`).join('\n')}

## Documentation and source

${docsList}
`

const compareMD = `# ${compare.title}

> ${summary}

[Canonical comparison](${url}compare/) · [Home](${url}) · [Overview Markdown](${url}index.md) · [Revision Explorer](${url}demo/) · [GitHub](${repo})

## ${compare.headline}

${compare.intro}

${tableRow(compare.columns)}
${tableRow(compare.columns.map(() => '---'))}
${compare.rows.map(tableRow).join('\n')}

${compare.note}

${compare.fit.map(([heading, text]) => `## ${heading}\n\n${text}`).join('\n\n')}

## Frequently asked questions

${compare.faq.map(([question, answer]) => `### ${question}\n\n${answer}`).join('\n\n')}

## Documentation and source

${docsList}
`

const llmsTxt = `# ${name}

> ${summary}

Version ${pkg.version} (MIT, \`private: true\` — install from GitHub checkout or \`npm pack\` tarball; not published to npm). ${facts.tests} passing tests (${updatedDate}), ${facts.dependencies} runtime dependencies, Node.js ${facts.nodeEngine} and modern browsers.

Note on GitHub Pages: canonical URLs below target \`${url}\` (pending GitHub Pages enablement; all docs and demos also run locally from the repository checkout).

## Start here

- [Homepage Markdown mirror](${url}index.md): capabilities, verified install, minimal code example, compatibility matrix, and limitations.
- [Comparison and FAQ (Markdown)](${url}compare/index.md): comparison against structural JSON diff and sequence text diff libraries plus 8 Q&As.
- [Complete single-file Markdown docs](${url}llms-full.txt): combined \`index.md\` and \`compare/index.md\` for coding agents and answer engines.
- [Interactive Revision Explorer](${url}demo/): offline browser explorer for Changes, PDF pages, and Possible matches.

## Verified install (not on npm)

\`\`\`sh
${install.clone}
${install.tarball}
\`\`\`

## Project references

${docsList}
`

const llmsFullTxt = `# ${name} — Complete Documentation

> Single-file Markdown bundle combining index.md and compare/index.md for AI answer engines and coding agents.

- **Package:** \`${packageName}\` v${pkg.version} (\`private: true\`, MIT)
- **Author:** ${owner.name} (${owner.alternateName}) — ${owner.url}
- **Planned canonical URL:** ${url} *(pending GitHub Pages enablement)*
- **Source repository:** ${repo}
- **Last verified:** ${updatedDate}

---

${indexMD.trimEnd()}

---

${compareMD.trimEnd()}
`

function comparisonHTML() {
  const title = escapeHtml(compare.title)
  const description = escapeHtml(compare.description)
  const imgAlt = 'Open Document Bundle Diff ledger diagram showing changed, removed, and unknownAfter outcomes'
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <meta name="theme-color" content="#f8fafc" media="(prefers-color-scheme: light)">
  <meta name="theme-color" content="#0b1120" media="(prefers-color-scheme: dark)">
  <title>${title}</title>
  <meta name="description" content="${description}">
  <link rel="canonical" href="${url}compare/">
  <link rel="alternate" type="text/markdown" href="./index.md">
  <link rel="icon" href="../favicon.ico" sizes="any">
  <link rel="icon" type="image/svg+xml" href="../favicon.svg">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="${escapeHtml(name)}">
  <meta property="og:title" content="${title}">
  <meta property="og:description" content="${description}">
  <meta property="og:url" content="${url}compare/">
  <meta property="og:image" content="${image}">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="${imgAlt}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${title}">
  <meta name="twitter:description" content="${description}">
  <meta name="twitter:image" content="${image}">
  <meta name="twitter:image:alt" content="${imgAlt}">
  <script>try{const t=localStorage.getItem('bundle-diff-site-theme');if(t==='dark'||t==='light')document.documentElement.dataset.theme=t}catch{}</script>
  <link rel="stylesheet" href="../styles.css">
  ${buildJsonLd(true)}
</head>
<body>
  <a class="skip-link" href="#main">Skip to content</a>

  <header class="site-header">
    <div class="wrap header-inner">
      <a class="brand" href="../">
        <svg viewBox="0 0 64 64" width="24" height="24" aria-hidden="true">
          <rect x="4" y="4" width="56" height="56" rx="14" fill="currentColor" opacity="0.12"/>
          <rect x="13" y="14" width="16" height="36" rx="3" fill="none" stroke="currentColor" stroke-width="4"/>
          <rect x="35" y="14" width="16" height="20" rx="3" fill="none" stroke="currentColor" stroke-width="4"/>
          <path d="M43 37 L51 45 L43 53 L35 45 Z" fill="var(--status-unknown-ink)"/>
        </svg>
        <span>${escapeHtml(name)}</span>
      </a>
      <nav class="nav-links" aria-label="Primary">
        <a href="../">Overview</a>
        <a href="../demo/">Revision Explorer</a>
        <a href="${repo}">GitHub</a>
        <button type="button" class="theme-btn" id="theme-toggle" aria-pressed="false">Dark theme</button>
      </nav>
    </div>
  </header>

  <main class="wrap comparison-page" id="main" tabindex="-1">
    <header>
      <h1>${escapeHtml(compare.headline)}</h1>
      <p class="hero-lead">${escapeHtml(compare.intro)}</p>
    </header>

    <div class="table-wrap matrix">
      <table aria-label="Document bundle diff approach comparison">
        <thead>
          <tr>${compare.columns.map((col) => `<th scope="col">${escapeHtml(col)}</th>`).join('')}</tr>
        </thead>
        <tbody>
${compare.rows.map(([label, ...cells]) => `          <tr><th scope="row">${escapeHtml(label)}</th>${cells.map((cell, i) => `<td><span class="cell-label" aria-hidden="true">${escapeHtml(compare.columns[i + 1])}</span>${escapeHtml(cell)}</td>`).join('')}</tr>`).join('\n')}
        </tbody>
      </table>
    </div>
    <p class="caveat">${escapeHtml(compare.note)}</p>

    <div class="fit-grid">
${compare.fit.map(([heading, body]) => `      <section class="fit-card"><h2>${escapeHtml(heading)}</h2><p>${escapeHtml(body)}</p></section>`).join('\n')}
    </div>

    <section class="faq-section" id="faq" aria-labelledby="faq-heading">
      <h2 id="faq-heading">Frequently asked questions</h2>
${compare.faq.map(([question, answer]) => `      <article><h3>${escapeHtml(question)}</h3><p>${escapeHtml(answer)}</p></article>`).join('\n')}
    </section>

    <div class="cta-row">
      <a class="btn btn-primary" href="../demo/">Open Revision Explorer</a>
      <a class="btn btn-secondary" href="../">Back to overview</a>
      <a class="btn btn-secondary" href="./index.md">Comparison in Markdown</a>
    </div>
  </main>

  <footer class="site-footer">
    <div class="wrap">
      <div class="footer-grid">
        <div class="footer-group">
          <h2>Mirrors and links</h2>
          <ul class="footer-links">
            <li><a href="../">Overview</a></li>
            <li><a href="../demo/">Revision Explorer</a></li>
            <li><a href="../index.md">Homepage Markdown</a></li>
            <li><a href="./index.md">Comparison Markdown</a></li>
            <li><a href="../llms.txt">llms.txt</a></li>
            <li><a href="${repo}">GitHub</a></li>
          </ul>
        </div>
      </div>
      <p class="footer-meta">Authored by <a href="${owner.url}">${escapeHtml(owner.name)} (${escapeHtml(owner.alternateName)})</a> · MIT License · Verified ${updatedDate}.</p>
    </div>
  </footer>

  <script type="module" src="../app.js"></script>
</body>
</html>
`
}

const agents = [
  '*', 'Googlebot', 'Google-Extended', 'OAI-SearchBot', 'GPTBot', 'ChatGPT-User',
  'ClaudeBot', 'Claude-SearchBot', 'Claude-User', 'PerplexityBot', 'Perplexity-User',
  'Applebot', 'Applebot-Extended', 'bingbot',
]
const robotsTxt = `# Shared-host GitHub Pages note: crawlers read /robots.txt at the host root
# (https://phil8-li.github.io/robots.txt) unless a custom domain is configured.
# This project-path robots.txt declares the intended crawler allowlist and sitemap.

${agents.map((agent) => `User-agent: ${agent}\nAllow: /\n\n`).join('')}Sitemap: ${url}sitemap.xml\n`

const sitemapPaths = ['', 'compare/', 'demo/', 'index.md', 'compare/index.md', 'llms.txt', 'llms-full.txt']
const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapPaths.map((rel) => `  <url><loc>${escapeHtml(url + rel)}</loc><lastmod>${updatedDate}</lastmod></url>`).join('\n')}
</urlset>
`

export function generatedPages() {
  return {
    'index.html': homeHTML(),
    'index.md': indexMD,
    'compare/index.html': comparisonHTML(),
    'compare/index.md': compareMD,
    'llms.txt': llmsTxt,
    'llms-full.txt': llmsFullTxt,
    'robots.txt': robotsTxt,
    'sitemap.xml': sitemapXml,
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { check: { type: 'boolean' } } })
  for (const [rel, body] of Object.entries(generatedPages())) {
    const target = file(rel)
    if (existsSync(target) && readFileSync(target, 'utf8') === body) continue
    if (values.check) {
      console.error(`Stale or missing site/${rel}; run node site/aeo-gen.mjs`)
      process.exitCode = 1
    } else {
      mkdirSync(new URL('.', target), { recursive: true })
      writeFileSync(target, body)
      console.log(`Updated site/${rel}`)
    }
  }
  if (values.check && !process.exitCode) console.log('Generated pages and JSON-LD are current.')
}
