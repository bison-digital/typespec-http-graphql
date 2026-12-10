import "@typespec/http";
import "typespec-http-graphql";

using Http;
using HttpGraphQL;

/**
 * A bookshop whose enums rename members on the wire with `@encodedName("application/json", ...)`.
 * openapi3 publishes each member as that name, else its value, else its name, and the library
 * validates the same, so the wire carries `"backorder"`, never `"delayed"`, and `"discontinued"`,
 * never `2`.
 */
@service(#{ title: "Stockroom" })
namespace Stockroom;

enum Stock {
  inStock,
  @encodedName("application/json", "backorder") delayed: "delayed",
  @encodedName("application/json", "discontinued") RETIRED: 2,
}

enum Medium {
  @encodedName("application/json", "print") paper: "paper",
  ebook,
}

model Book {
  id: string;
  stock: Stock;
  medium: Medium;
}

model Copy {
  id: string;
  medium: Medium;
  book_id: string;
}

@route("/books")
interface Books {
  @get read(@path id: string): Book;
  @get list(@query stock?: Stock = Stock.RETIRED): Book[];
  @post create(@body book: Book): Book;
}

@route("/copies")
interface Copies {
  @get read(@path id: string): Copy;
}

@@queryField(Books.read, "book");
@@queryField(Books.list, "books");
@@mutationField(Books.create, "createBook");
@@queryField(Copies.read, "copy");

// Chosen by the value the wire carries, the member's encoded name.
@@link(Copy, "printed", Books.read, #{ id: "book_id" }, #{ when: #{ medium: "print" } });

// The member's declared value, which the wire never carries: dropped.
@@link(Copy, "declared", Books.read, #{ id: "book_id" }, #{ when: #{ medium: "paper" } });
