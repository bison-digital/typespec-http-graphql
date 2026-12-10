import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type ExecutionResult, type GraphQLSchema, graphql } from "graphql";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type CompiledFixture, compileFixture } from "../support/compile-fixture.js";

/**
 * **Enum members renamed on the wire, through the emitted schema.** `@typespec/openapi3` publishes a
 * member as its `application/json` `@encodedName`, else its value, else its name, and the library
 * validates the same, so the wire carries `"backorder"` for `Stock.delayed` and `"discontinued"` for
 * `Stock.RETIRED: 2`. A GraphQL enum value keeps the member's name, `DELAYED`, and stands for the
 * wire value the document publishes, in an answer, an argument, a default and a link's `when`.
 */

const here = fileURLToPath(new URL(".", import.meta.url));

interface Book {
	readonly id: string;
	readonly stock: string;
	readonly medium: string;
}

const BOOKS: Readonly<Record<string, Book>> = {
	b1: { id: "b1", stock: "backorder", medium: "print" },
	b2: { id: "b2", stock: "discontinued", medium: "ebook" },
};

let compiled: CompiledFixture;
let schema: GraphQLSchema;
let sdl = "";
let calls: string[];

beforeAll(async () => {
	compiled = await compileFixture(here, "bookshop");
	sdl = readFileSync(join(compiled.outDir, "schema.graphql"), "utf8");
	const generated = (await import(join(compiled.outDir, "graphql.gen.ts"))) as {
		readonly createSchema: (handlersFor: () => object, deps: object) => GraphQLSchema;
	};
	const handlers = {
		Books_read: (_caller: unknown, { id }: { readonly id: string }) => {
			calls.push(`Books_read ${id}`);
			return { status: 200, body: BOOKS[id] };
		},
		Books_list: (_caller: unknown, input: { readonly stock?: string }) => {
			calls.push(`Books_list ${JSON.stringify(input)}`);
			return { status: 200, body: Object.values(BOOKS) };
		},
		// A body's fields, merged: the input `createBook` takes is the body itself.
		Books_create: (_caller: unknown, book: Book) => {
			calls.push(`Books_create ${JSON.stringify(book)}`);
			return { status: 200, body: book };
		},
		Copies_read: (_caller: unknown, { id }: { readonly id: string }) => ({
			status: 200,
			body: { id, medium: id === "c1" ? "print" : "ebook", book_id: "b1" },
		}),
	};
	schema = generated.createSchema(() => handlers, {
		authorize: () => "allow",
		context: () => ({ subject: "stockroom" }),
	});
}, 300_000);

beforeEach(() => {
	calls = [];
});

const run = (source: string): Promise<ExecutionResult> =>
	graphql({ schema, source, contextValue: {} });

describe("an enum member renamed on the wire", () => {
	it("is answered as its member's value for the encoded name the handler returns", async () => {
		expect(
			await run(`{ b1: book(id: "b1") { stock medium } b2: book(id: "b2") { stock medium } }`),
		).toEqual({
			data: {
				b1: { stock: "DELAYED", medium: "PAPER" },
				b2: { stock: "RETIRED", medium: "EBOOK" },
			},
		});
	});

	it("is sent to the handler as its encoded name, and the library's validator accepts it", async () => {
		const result = await run(
			`mutation { createBook(input: { id: "b3", stock: DELAYED, medium: PAPER }) { ... on Book { id stock medium } } }`,
		);
		expect(result).toEqual({
			data: { createBook: { id: "b3", stock: "DELAYED", medium: "PAPER" } },
		});
		expect(calls).toEqual([
			`Books_create ${JSON.stringify({ id: "b3", stock: "backorder", medium: "print" })}`,
		]);
	});

	it("is a default stated by the member's name, sent as its encoded name", async () => {
		expect(sdl).toContain("books(stock: Stock = RETIRED): [Book!]");
		const result = await run(`{ books { id } }`);
		expect(result.errors).toBeUndefined();
		expect(calls).toEqual([`Books_list ${JSON.stringify({ stock: "discontinued" })}`]);
	});

	it("chooses a link whose `when` names the encoded name, and only for that value", async () => {
		const result = await run(
			`{ c1: copy(id: "c1") { printed { ... on Book { id } } } c2: copy(id: "c2") { printed { ... on Book { id } } } }`,
		);
		expect(result).toEqual({
			data: { c1: { printed: { id: "b1" } }, c2: { printed: null } },
		});
		expect(calls).toEqual(["Books_read b1"]);
	});

	it("drops a link whose `when` names the member's declared value, which the wire never carries", () => {
		expect(compiled.messages.filter((each) => each.code.endsWith("/link-when-mismatch"))).toEqual([
			{
				code: "typespec-http-graphql/link-when-mismatch",
				message:
					"The link 'Copy.declared' cannot be chosen as its 'when' says: 'medium' never holds 'paper', so the link is dropped. The operation is still served over HTTP.",
			},
		]);
		expect(sdl).not.toContain("declared:");
	});
});
