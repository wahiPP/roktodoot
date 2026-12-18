import { render, screen } from "@testing-library/react";
import { BloodTag } from "@/components/BloodTag";
import { StatusBadge, UrgencyTag } from "@/components/StatusBadge";

describe("StatusBadge", () => {
  it("describes a running wave in plain words", () => {
    render(<StatusBadge status="WAVE_2" />);
    expect(screen.getByText("Widening the search to 10 km")).toHaveAttribute("data-tone", "rokto");
  });

  it("shows Bangla text", () => {
    render(<StatusBadge status="ACCEPTED" lang="bn" />);
    expect(screen.getByText("রক্তদাতা পাওয়া গেছে")).toBeInTheDocument();
  });
});

describe("UrgencyTag", () => {
  it("only renders for critical requests", () => {
    const { container, rerender } = render(<UrgencyTag urgency="normal" label="Critical" />);
    expect(container).toBeEmptyDOMElement();
    rerender(<UrgencyTag urgency="critical" label="Critical" />);
    expect(screen.getByText("Critical")).toBeInTheDocument();
  });
});

describe("BloodTag", () => {
  it("names the group for screen readers", () => {
    render(<BloodTag group="O-" />);
    const tag = screen.getByLabelText("Blood group O negative");
    expect(tag).toHaveAttribute("data-abo", "O");
    expect(tag).toHaveTextContent("O−");
  });

  it("shows a placeholder when the group is unknown", () => {
    render(<BloodTag group={null} />);
    expect(screen.getByText("?")).toBeInTheDocument();
  });
});
