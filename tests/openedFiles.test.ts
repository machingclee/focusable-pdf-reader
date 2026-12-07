import { describe, expect, test } from "bun:test";
import { dispatchOpenedFiles } from "../src/useOpenedFiles";

describe("dispatchOpenedFiles", () => {
  test("opens only PDF paths in arrival order when mixed files arrive", () => {
    const opened: string[][] = [];
    let rejected = 0;

    dispatchOpenedFiles(["/tmp/readme.txt", "/tmp/first.pdf", "/tmp/second.PDF", "/tmp/img.png"], {
      openPaths: (paths) => {
        opened.push(paths);
      },
      onRejected: () => {
        rejected += 1;
      },
    });

    expect(opened).toEqual([["/tmp/first.pdf", "/tmp/second.PDF"]]);
    expect(rejected).toBe(0);
  });

  test("rejects when only non-PDF files arrive", () => {
    const opened: string[][] = [];
    let rejected = 0;

    dispatchOpenedFiles(["/tmp/readme.txt", "/tmp/photo.png"], {
      openPaths: (paths) => {
        opened.push(paths);
      },
      onRejected: () => {
        rejected += 1;
      },
    });

    expect(opened).toEqual([]);
    expect(rejected).toBe(1);
  });

  test("does nothing when the drained list is empty", () => {
    const opened: string[][] = [];
    let rejected = 0;

    dispatchOpenedFiles([], {
      openPaths: (paths) => {
        opened.push(paths);
      },
      onRejected: () => {
        rejected += 1;
      },
    });

    expect(opened).toEqual([]);
    expect(rejected).toBe(0);
  });
});
