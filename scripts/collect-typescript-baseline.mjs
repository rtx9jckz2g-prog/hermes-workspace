#!/usr/bin/env node

import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import ts from 'typescript'

function argumentValue(name) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}

const outputArgument = argumentValue('--output-file')
if (!outputArgument) {
  console.error('TypeScript baseline collector requires --output-file')
  process.exit(1)
}

const outputPath = resolve(outputArgument)
const temporaryPath = `${outputPath}.${process.pid}.tmp`

try {
  const configFile = ts.findConfigFile(
    process.cwd(),
    ts.sys.fileExists,
    'tsconfig.json',
  )
  if (!configFile) {
    throw new Error('tsconfig.json was not found')
  }

  const config = ts.readConfigFile(configFile, ts.sys.readFile)
  if (config.error) {
    throw new Error(
      ts.flattenDiagnosticMessageText(config.error.messageText, '\n'),
    )
  }
  const parsed = ts.parseJsonConfigFileContent(
    config.config,
    ts.sys,
    dirname(configFile),
    { noEmit: true },
    configFile,
  )
  const program = ts.createProgram({
    rootNames: parsed.fileNames,
    options: parsed.options,
    projectReferences: parsed.projectReferences,
  })
  const diagnostics = [
    ...parsed.errors,
    ...ts.getPreEmitDiagnostics(program),
  ].filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error)
  const sourceFileCount = program
    .getSourceFiles()
    .filter((sourceFile) => !sourceFile.isDeclarationFile).length
  const artifact = {
    schemaVersion: 1,
    complete: true,
    configFile: resolve(configFile),
    rootFileCount: parsed.fileNames.length,
    sourceFileCount,
    diagnostics: diagnostics.length,
  }

  mkdirSync(dirname(outputPath), { recursive: true })
  writeFileSync(temporaryPath, `${JSON.stringify(artifact, null, 2)}\n`, {
    mode: 0o600,
  })
  renameSync(temporaryPath, outputPath)
  process.stdout.write(`${JSON.stringify(artifact)}\n`)
  process.exitCode = diagnostics.length === 0 ? 0 : 2
} catch (error) {
  rmSync(temporaryPath, { force: true })
  const message = error instanceof Error ? error.message : 'unknown failure'
  console.error(`TypeScript baseline collector failed: ${message}`)
  process.exitCode = 1
}
