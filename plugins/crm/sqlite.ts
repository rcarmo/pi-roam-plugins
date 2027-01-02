// Typed row projections and synchronous transactions over Node's SQLite driver.
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

export class CrmDatabase {
	readonly #db: DatabaseSync;
	#depth = 0;

	constructor(path: string) {
		this.#db = new DatabaseSync(path);
	}

	exec(sql: string) {
		this.#db.exec(sql);
	}

	close() {
		this.#db.close();
	}

	query<Row, Params extends SQLInputValue[]>(sql: string) {
		const statement = this.#db.prepare(sql);
		return {
			get: (...args: Params): Row | null => {
				const row = statement.get(...args);
				return row ? ({ ...row } as Row) : null;
			},
			all: (...args: Params): Row[] => statement.all(...args).map((row) => ({ ...row }) as Row),
		};
	}

	prepare(sql: string) {
		const statement = this.#db.prepare(sql);
		return {
			run: (...args: SQLInputValue[]) => ({ changes: Number(statement.run(...args).changes) }),
		};
	}

	/** A synchronous deferred read transaction; it never takes the writer lock. */
	snapshot<T>(read: () => T): T {
		this.exec("BEGIN");
		try {
			const result = read();
			this.exec("COMMIT");
			return result;
		} catch (error) {
			this.exec("ROLLBACK");
			throw error;
		}
	}

	transaction<Args extends unknown[], Answer>(write: (...args: Args) => Answer) {
		return (...args: Args): Answer => {
			const depth = this.#depth;
			const key = `crm_${depth}`;
			this.exec(depth === 0 ? "BEGIN IMMEDIATE" : `SAVEPOINT ${key}`);
			this.#depth++;
			try {
				const result = write(...args);
				this.exec(depth === 0 ? "COMMIT" : `RELEASE ${key}`);
				return result;
			} catch (error) {
				this.exec(depth === 0 ? "ROLLBACK" : `ROLLBACK TO ${key}; RELEASE ${key}`);
				throw error;
			} finally {
				this.#depth--;
			}
		};
	}
}
