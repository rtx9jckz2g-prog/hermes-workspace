import { pathToFileURL } from 'node:url'
import { reconcileCompanyPrivateOperation } from '../src/server/company-private-operation-reconciliation'

function main(): void {
  const [stateDir, resultDirectory, journalDirectory, operationId, workSpecDigest] = process.argv.slice(2)
  if (!stateDir || !resultDirectory || !journalDirectory || !operationId || !workSpecDigest || process.argv.length !== 7) throw new Error('usage: company_private_operation_reconcile <stateDir> <resultDirectory> <journalDirectory> <operationId> <workSpecDigest>')
  process.stdout.write(`${JSON.stringify(reconcileCompanyPrivateOperation({ stateDir, resultDirectory, journalDirectory, operationId, workSpecDigest }))}\n`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) try { main() } catch (error) { console.error(error instanceof Error ? error.message : 'Reconciliation failed'); process.exitCode = 1 }
