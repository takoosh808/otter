import { knowledgeSql } from "./knowledge-schema.js";
import { securePath } from "./storage.js";
import { matchFields, busyTimeout } from "./contracts.js";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
export class Transaction {
  private constructor(private readonly connection: DatabaseSync) {}

  #active = true;
  #statement(sql: string) {
    if (!this.#active) throw Error("Transaction ended");
    return this.connection.prepare(sql);
  }
  run(sql: `INSERT ${string}` | `UPDATE ${string}`, ...args: SQLInputValue[]) {
    return this.#statement(sql).run(...args);
  }
  get(sql: `SELECT ${string}`, ...args: SQLInputValue[]) {
    return this.#statement(sql).get(...args);
  }
  all(sql: `SELECT ${string}`, ...args: SQLInputValue[]) {
    return this.#statement(sql).all(...args);
  }

  static run(
    db: DatabaseSync,
    action: (transaction: Transaction) => Record<string, unknown>,
  ) {
    const tx = new Transaction(db);
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = action(tx);
      db.exec("COMMIT");
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    } finally {
      tx.#active = false;
    }
  }
}
export function openDatabase(path: string, busyTimeoutMs: number) {
  const timeout = busyTimeout.parse(busyTimeoutMs);
  const db = connect(securePath(path), timeout);

  try {
    db.exec(`
${knowledgeSql}
CREATE TABLE IF NOT EXISTS sharing(org TEXT,project TEXT,user TEXT,enabled INTEGER,summary TEXT,PRIMARY KEY(org,project,user));
CREATE TABLE IF NOT EXISTS tasks(org TEXT,project TEXT,id TEXT,active INTEGER,data TEXT,PRIMARY KEY(org,project,id));
CREATE TABLE IF NOT EXISTS events(org TEXT,project TEXT,sender TEXT,id TEXT,recipient TEXT,data TEXT,PRIMARY KEY(org,project,sender,id));
CREATE INDEX IF NOT EXISTS inbox ON events(org,project,recipient);
CREATE INDEX IF NOT EXISTS pending_messages ON events(org,project,recipient) WHERE json_extract(data,'$.status')<>'acknowledged';
CREATE INDEX IF NOT EXISTS sent ON events(org,project,sender);
CREATE INDEX IF NOT EXISTS conversation ON events(org,project,sender,recipient);
CREATE INDEX IF NOT EXISTS disputes ON events(org,project,sender,recipient) WHERE json_extract(data,'$.disagreement')=1;
CREATE TABLE IF NOT EXISTS dismissals(org TEXT,project TEXT,task TEXT,evidence TEXT,PRIMARY KEY(org,project,task,evidence));
CREATE TABLE IF NOT EXISTS usage(org TEXT,project TEXT,calls INTEGER,PRIMARY KEY(org,project));
`);
    for (const field of matchFields)
      db.exec(
        `CREATE INDEX IF NOT EXISTS active_${field} ON tasks(org,project,json_extract(data,'$.${field}')) WHERE active=1`,
      );
  } catch (error) {
    db.close();
    throw error;
  }
  return {
    close: () => db.close(),
    run: (action: (transaction: Transaction) => Record<string, unknown>) =>
      Transaction.run(db, action),
  };
}

function connect(
  path: ReturnType<typeof securePath>,
  timeout: ReturnType<typeof busyTimeout.parse>,
) {
  return new DatabaseSync(path, { timeout });
}
