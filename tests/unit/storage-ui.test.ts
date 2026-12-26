import { expect, it } from "vitest";
import { COUNT_UNIT_LABEL, STORAGE_STATUS_LABEL, isStorageNode } from "@/lib/storage";

it("the panel opens only for the storage ids the server answers for", () => {
  for (const id of ["baalda", "baalda/vault/kokikillara", "baalda/folder/abc", "baalda/root/abc",
    "corpus", "corpus/table/main.docs", "register", "register/base/base1", "brain", "omnigraph",
    "omnigraph/graph/work", "vault", "proxmox", "proxmox/host/amd", "coolify", "coolify/app/app1"]) {
    expect(isStorageNode(id), id).toBe(true);
  }
  for (const id of ["archestra", "vault/entry/1", "baalda/store/notes", "brain/bank/x", "baalda/vault",
    "baalda/vault/a/b", "register/base", "", "baaldax", "coolify/volume/x"]) {
    expect(isStorageNode(id), id).toBe(false);
  }
});

it("readability words never promise health and a missing count is not a zero", () => {
  expect(STORAGE_STATUS_LABEL).toEqual({
    ok: "Чете се", partial: "Чете се частично", unreadable: "Не се чете", stale: "Няма свежи данни",
  });
  expect(COUNT_UNIT_LABEL.notes).toBe("бележки");
});
