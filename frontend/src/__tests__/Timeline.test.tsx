import { render, screen } from "@testing-library/react";
import { Timeline } from "@/components/Timeline";

describe("Timeline", () => {
  it("lists agent decisions in order", () => {
    render(
      <Timeline
        items={[
          { id: 1, type: "parsed", message: "Intake agent parsed the request (rules)", created_at: "2026-11-01T04:00:00Z" },
          { id: 2, type: "trust_scored", message: "Trust score 80/100: published to donors", created_at: "2026-11-01T04:00:01Z" },
          { id: 3, type: "wave_started", message: "Wave 1 started: 5 donor(s) within 5 km", created_at: "2026-11-01T04:00:02Z" },
        ]}
      />,
    );
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[2]).toHaveTextContent("Wave 1 started");
  });

  it("renders nothing when empty", () => {
    const { container } = render(<Timeline items={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
