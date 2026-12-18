import type { CatalogItem, ProjectData } from '../types'
import { ProjectDataSchema } from './schema'
import { migrateProject, MigrationError } from './migrations'

export interface ProjectIssue {
  level: 'error' | 'warning'
  path: string
  message: string
}

export class ProjectParseError extends Error {
  issues: ProjectIssue[]
  constructor(message: string, issues: ProjectIssue[]) {
    super(message)
    this.issues = issues
    this.name = 'ProjectParseError'
  }
}

export interface ParseOptions {
  /** If provided, references to unknown catalog ids and anchor ids are reported as warnings. */
  catalog?: CatalogItem[]
  /**
   * Catalogue revision in use. A project composed with another revision, or
   * naming none, is reported: its ids may not mean the same products.
   */
  catalogRevision?: string
}

export interface ParseResult {
  project: ProjectData
  warnings: ProjectIssue[]
}

export function serializeProject(p: ProjectData): string {
  return JSON.stringify(parseProject(p).project, null, 2)
}

export function parseProject(raw: string | unknown, opts: ParseOptions = {}): ParseResult {
  const obj = typeof raw === 'string' ? safeJsonParse(raw) : raw

  let migrated: ProjectData
  try {
    migrated = migrateProject(obj)
  } catch (e) {
    if (e instanceof MigrationError) {
      throw new ProjectParseError(e.message, [
        { level: 'error', path: '$.version', message: e.message },
      ])
    }
    throw e
  }

  const result = ProjectDataSchema.safeParse(migrated)
  if (!result.success) {
    const issues = result.error.issues.map<ProjectIssue>((iss) => ({
      level: 'error',
      path: '$' + (iss.path.length ? '.' + iss.path.join('.') : ''),
      message: iss.message,
    }))
    throw new ProjectParseError('Project failed schema validation', issues)
  }

  const project = result.data as ProjectData
  const warnings = collectReferenceWarnings(project, opts.catalog)
  if (opts.catalogRevision && !project.catalog) {
    warnings.push({ level: 'warning', path: '$.catalog', message: `project names no catalogue revision; opened with ${opts.catalogRevision}` })
  } else if (opts.catalogRevision && project.catalog && project.catalog.revision !== opts.catalogRevision) {
    warnings.push({ level: 'warning', path: '$.catalog.revision', message: `project composed with catalogue revision ${project.catalog.revision}, not ${opts.catalogRevision}` })
  }
  return { project, warnings }
}

function safeJsonParse(s: string): unknown {
  try {
    return JSON.parse(s)
  } catch (e) {
    throw new ProjectParseError('Project JSON is malformed', [
      { level: 'error', path: '$', message: (e as Error).message },
    ])
  }
}

function collectReferenceWarnings(p: ProjectData, catalog?: CatalogItem[]): ProjectIssue[] {
  const warnings: ProjectIssue[] = []
  // A generated object brings its recipe along: it is in no catalogue.
  const catalogIds = new Set([...catalog?.map((c) => c.id) ?? [], ...p.shapes?.map((shape) => shape.id) ?? []])
  const anchorIds = new Set(p.enclosure.anchors?.map((a) => a.id) ?? [])

  p.items.forEach((it, idx) => {
    if (catalog && !catalogIds.has(it.catalogId)) {
      warnings.push({
        level: 'warning',
        path: `$.items[${idx}].catalogId`,
        message: `catalog id "${it.catalogId}" not present in current catalog`,
      })
    }

    it.constraints?.forEach((c, ci) => {
      if (c.type === 'snapToAnchor' && c.target && !anchorIds.has(c.target)) {
        warnings.push({
          level: 'warning',
          path: `$.items[${idx}].constraints[${ci}].target`,
          message: `anchor "${c.target}" referenced but not defined in enclosure.anchors`,
        })
      }
    })
  })

  return warnings
}
