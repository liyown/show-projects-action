import * as core from '@actions/core'
import * as github from '@actions/github'
import * as fs from 'fs'
import * as path from 'path'

export interface Repository {
  name: string
  description: string | null
  html_url: string
  created_at: string
  updated_at: string
  pushed_at: string
  stargazers_count: number
  language: string | null
  fork: boolean
  archived: boolean
}

export type OutputFormat = 'list' | 'table'
export type SortBy = 'created' | 'stars' | 'updated' | 'pushed'

function mapToRepository(repo: Record<string, unknown>): Repository {
  return {
    name: String(repo.name),
    description: repo.description ? String(repo.description) : null,
    html_url: String(repo.html_url),
    created_at: String(repo.created_at || ''),
    updated_at: String(repo.updated_at || ''),
    pushed_at: String(repo.pushed_at || ''),
    stargazers_count: Number(repo.stargazers_count || 0),
    language: repo.language ? String(repo.language) : null,
    fork: Boolean(repo.fork),
    archived: Boolean(repo.archived)
  }
}

export function sortRepositories(
  repos: Repository[],
  sortBy: SortBy
): Repository[] {
  const copy = [...repos]
  if (sortBy === 'stars') {
    return copy.sort(
      (a, b) =>
        b.stargazers_count - a.stargazers_count ||
        b.pushed_at.localeCompare(a.pushed_at) ||
        a.name.localeCompare(b.name)
    )
  }
  if (sortBy === 'updated') {
    return copy.sort((a, b) => b.updated_at.localeCompare(a.updated_at))
  }
  if (sortBy === 'pushed') {
    return copy.sort((a, b) => b.pushed_at.localeCompare(a.pushed_at))
  }
  return copy.sort((a, b) => b.created_at.localeCompare(a.created_at))
}

function formatDescription(
  raw: string | null,
  maxLength: number,
  escapePipes: boolean
): string {
  if (!raw) return ''
  let text = raw.replace(/\s+/g, ' ').trim()
  if (maxLength > 0 && text.length > maxLength) {
    text = `${text.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`
  }
  if (escapePipes) {
    text = text.replace(/\|/g, '\\|')
  }
  return text
}

export function renderProjectsMarkdown(
  repos: Repository[],
  options: {
    format: OutputFormat
    maxDescriptionLength: number
    showLanguage: boolean
    showStars: boolean
  }
): string {
  if (options.format === 'table') {
    const headers = ['Repository', 'Description']
    const aligns = [':---', ':---']
    if (options.showLanguage) {
      headers.push('Language')
      aligns.push(':---')
    }
    if (options.showStars) {
      headers.push('Stars')
      aligns.push('---:')
    }
    const lines = [`| ${headers.join(' | ')} |`, `| ${aligns.join(' | ')} |`]
    for (const repo of repos) {
      const desc =
        formatDescription(
          repo.description,
          options.maxDescriptionLength,
          true
        ) || '—'
      const cells = [`[${repo.name}](${repo.html_url})`, desc]
      if (options.showLanguage) {
        cells.push(repo.language || '—')
      }
      if (options.showStars) {
        cells.push(
          repo.stargazers_count > 0
            ? repo.stargazers_count.toLocaleString('en-US')
            : '—'
        )
      }
      lines.push(`| ${cells.join(' | ')} |`)
    }
    return lines.join('\n')
  }

  return repos
    .map((repo) => {
      const desc = formatDescription(
        repo.description,
        options.maxDescriptionLength,
        false
      )
      return `- [${repo.name}](${repo.html_url})${desc ? ` - ${desc}` : ''}`
    })
    .join('\n')
}

export async function run(): Promise<void> {
  try {
    const token = core.getInput('token', { required: true })
    const owner = core.getInput('owner', { required: true })
    const readmePath = core.getInput('readme-path') || 'README.md'
    const marker = core.getInput('marker') || '<!--PROJECTS-->'
    const excludeInput = core.getInput('exclude') || ''
    const includeForks = core.getInput('include-forks') === 'true'
    const includeArchived = core.getInput('include-archived') !== 'false'
    const formatInput = (core.getInput('format') || 'list').toLowerCase()
    const format: OutputFormat = formatInput === 'table' ? 'table' : 'list'
    const sortInput = (core.getInput('sort-by') || 'created').toLowerCase()
    const sortBy: SortBy =
      sortInput === 'stars' || sortInput === 'updated' || sortInput === 'pushed'
        ? sortInput
        : 'created'
    const maxDescriptionLength = Math.max(
      0,
      Number.parseInt(core.getInput('max-description-length') || '0', 10) || 0
    )
    const showLanguage = core.getInput('show-language') !== 'false'
    const showStars = core.getInput('show-stars') !== 'false'
    const excludeSet = new Set(
      excludeInput
        .split(/[,\n]/)
        .map((s) => s.trim().toLowerCase())
        .filter((s) => s.length > 0)
    )
    const commit = core.getInput('commit') === 'true'
    const commitMessage =
      core.getInput('commit-message') || 'docs: update projects list'

    const octokit = github.getOctokit(token)

    let isOrg = false
    try {
      await octokit.rest.orgs.get({ org: owner })
      isOrg = true
    } catch {
      isOrg = false
    }

    core.info(
      `Fetching repositories for ${isOrg ? 'organization' : 'user'}: ${owner}`
    )

    const repos: Repository[] = []
    let page = 1
    const perPage = 100

    while (true) {
      const response = isOrg
        ? await octokit.rest.repos.listForOrg({
            org: owner,
            per_page: perPage,
            page,
            sort: 'created',
            direction: 'desc'
          })
        : await octokit.rest.repos.listForUser({
            username: owner,
            per_page: perPage,
            page,
            sort: 'created',
            direction: 'desc'
          })

      if (response.data.length === 0) {
        break
      }

      repos.push(...response.data.map(mapToRepository))
      page++

      if (response.data.length < perPage) {
        break
      }
    }

    const filteredRepos = sortRepositories(
      repos.filter(
        (repo) =>
          !excludeSet.has(repo.name.toLowerCase()) &&
          (includeForks || !repo.fork) &&
          (includeArchived || !repo.archived)
      ),
      sortBy
    )

    core.info(`Found ${filteredRepos.length} repositories`)

    const projectsMarkdown = renderProjectsMarkdown(filteredRepos, {
      format,
      maxDescriptionLength,
      showLanguage,
      showStars
    })

    const workspacePath = process.env.GITHUB_WORKSPACE || '.'
    const fullReadmePath = path.join(workspacePath, readmePath)

    if (!fs.existsSync(fullReadmePath)) {
      core.setFailed(`README file not found: ${fullReadmePath}`)
      return
    }

    const originalContent = fs.readFileSync(fullReadmePath, 'utf-8')
    let readmeContent = originalContent

    if (!readmeContent.includes(marker)) {
      core.setFailed(
        `Marker "${marker}" not found in ${readmePath}. Please add the marker to your README.`
      )
      return
    }

    const startMarker = marker
    const endMarker = marker.replace(/^<!--/, '<!--/').replace(/-->$/, '-->')

    const startRegex = escapeRegExp(startMarker)
    const endRegex = escapeRegExp(endMarker)
    const pairedRegex = new RegExp(
      `(${startRegex})[\\s\\S]*?(${endRegex})`,
      'g'
    )

    if (pairedRegex.test(readmeContent)) {
      readmeContent = readmeContent.replace(
        pairedRegex,
        `$1\n${projectsMarkdown}\n$2`
      )
    } else {
      const markerIndex = readmeContent.indexOf(startMarker)
      const afterMarker = readmeContent.substring(
        markerIndex + startMarker.length
      )
      readmeContent =
        readmeContent.substring(0, markerIndex + startMarker.length) +
        '\n' +
        projectsMarkdown +
        afterMarker
    }

    if (readmeContent === originalContent) {
      core.info(`No changes detected in ${readmePath}`)
      core.setOutput('projects-count', filteredRepos.length.toString())
      return
    }

    fs.writeFileSync(fullReadmePath, readmeContent)

    core.info(
      `Successfully updated ${readmePath} with ${filteredRepos.length} projects`
    )

    if (commit) {
      core.info('Committing changes...')

      const githubActor = process.env.GITHUB_ACTOR
      const githubRepo = process.env.GITHUB_REPOSITORY
      const githubSha = process.env.GITHUB_SHA

      if (!githubActor || !githubRepo || !githubSha) {
        core.warning('Missing environment variables for commit, skipping...')
      } else {
        const [repoOwner, repoName] = githubRepo.split('/')

        let committed = false
        let retries = 3

        while (!committed && retries > 0) {
          try {
            let fileSha = ''
            try {
              const fileResponse = await octokit.rest.repos.getContent({
                owner: repoOwner,
                repo: repoName,
                path: readmePath
              })
              if (
                !Array.isArray(fileResponse.data) &&
                fileResponse.data.type === 'file'
              ) {
                fileSha = fileResponse.data.sha
              }
            } catch {
              // File might be new, continue without SHA
            }

            const commitResponse =
              await octokit.rest.repos.createOrUpdateFileContents({
                owner: repoOwner,
                repo: repoName,
                path: readmePath,
                message: commitMessage,
                content: Buffer.from(readmeContent).toString('base64'),
                sha: fileSha || undefined
              })

            core.info(`Committed as: ${commitResponse.data.commit.sha}`)
            committed = true
          } catch (error) {
            retries--
            if (retries > 0) {
              core.warning(
                `Commit failed, retrying... (${retries} retries left)`
              )
              await new Promise((resolve) => setTimeout(resolve, 1000))
            } else {
              throw error
            }
          }
        }
      }
    }

    core.setOutput('projects-count', filteredRepos.length.toString())
  } catch (error) {
    if (error instanceof Error) {
      core.setFailed(error.message)
    }
  }
}

function escapeRegExp(string: string): string {
  return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
