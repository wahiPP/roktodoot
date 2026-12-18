import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DonorCard } from "@/components/DonorCard";
import type { InboxItem } from "@/lib/types";

const item: InboxItem = {
  request_id: 3,
  blood_group: "B-",
  units: 1,
  hospital_name: "Square Hospital",
  city: "Dhaka",
  urgency: "critical",
  needed_by: null,
  distance_km: 2.4,
  wave: 1,
  status: "WAVE_1",
  response: "pending",
  sent_at: "2026-11-01T04:00:00Z",
};

describe("DonorCard", () => {
  it("shows what is needed and how far away", () => {
    render(<DonorCard item={item} />);
    expect(screen.getByLabelText("Blood group B negative")).toBeInTheDocument();
    expect(screen.getByText(/Square Hospital/)).toBeInTheDocument();
    expect(screen.getByText("2.4 km")).toBeInTheDocument();
    expect(screen.getByText("Critical")).toBeInTheDocument();
  });

  it("never shows a phone number", () => {
    const { container } = render(<DonorCard item={item} />);
    expect(container.textContent).not.toMatch(/01[3-9]\d{8}/);
  });

  it("sends accept and decline", async () => {
    const onRespond = vi.fn();
    render(<DonorCard item={item} onRespond={onRespond} />);
    await userEvent.click(screen.getByRole("button", { name: "I can donate" }));
    await userEvent.click(screen.getByRole("button", { name: "Not this time" }));
    expect(onRespond.mock.calls).toEqual([[true], [false]]);
  });
});
