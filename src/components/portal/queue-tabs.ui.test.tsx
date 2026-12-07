// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));

import { QueueTabs } from "./queue-tabs";

afterEach(() => {
  cleanup();
  push.mockReset();
});

describe("QueueTabs", () => {
  it("basılan sekme sunucu cevabını beklemeden seçili görünür ve sayfa istenir", () => {
    render(
      <QueueTabs active="queue">
        <p>Kuyruk içeriği</p>
      </QueueTabs>
    );
    const archive = screen.getByRole("link", { name: "Arşiv" });
    expect(archive.getAttribute("href")).toBe("/portal?sekme=arsiv");
    expect(archive.getAttribute("aria-current")).toBeNull();

    fireEvent.click(archive);
    expect(archive.getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "Kuyruk" }).getAttribute("aria-current")).toBeNull();
    expect(push).toHaveBeenCalledWith("/portal?sekme=arsiv");
    expect(screen.getByText("Kuyruk içeriği")).toBeTruthy();
  });

  it("değiştirici tuşla tıklama (yeni sekmede aç) yakalanmaz", () => {
    render(<QueueTabs active="queue">x</QueueTabs>);
    fireEvent.click(screen.getByRole("link", { name: "Arşiv" }), { metaKey: true });
    expect(push).not.toHaveBeenCalled();
  });

  it("zaten açık sekmeye basmak sayfa istemez", () => {
    render(<QueueTabs active="archive">x</QueueTabs>);
    fireEvent.click(screen.getByRole("link", { name: "Arşiv" }));
    expect(push).not.toHaveBeenCalled();
  });
});
