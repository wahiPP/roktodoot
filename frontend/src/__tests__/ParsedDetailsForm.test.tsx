import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { initialValues, ParsedDetailsForm, toPayload } from "@/components/ParsedDetailsForm";
import type { BloodRequest, Hospital } from "@/lib/types";

const hospitals: Hospital[] = [
  { id: 1, name: "Dhaka Medical College Hospital", city: "Dhaka", lat: 23.7, lng: 90.4, verified: true },
  { id: 2, name: "Square Hospital", city: "Dhaka", lat: 23.75, lng: 90.38, verified: true },
];

const parsed = {
  id: 7,
  status: "PARSED",
  blood_group: "O+",
  units: 2,
  hospital_id: 1,
  hospital_name: "Dhaka Medical College Hospital",
  needed_by: "2026-11-01T16:00:00Z",
  urgency: "normal",
  contact_phone: null,
  missing: ["contact_phone"],
  follow_up: { en: "Which phone number should the donor call?", bn: "রক্তদাতা কোন নম্বরে ফোন করবেন?" },
} as unknown as BloodRequest;

describe("ParsedDetailsForm", () => {
  it("pre-fills what the intake agent understood", () => {
    render(<ParsedDetailsForm request={parsed} hospitals={hospitals} submitLabel="Confirm" onSubmit={() => {}} />);
    expect(screen.getByRole("radio", { name: "O+" })).toBeChecked();
    expect(screen.getByLabelText("Bags")).toHaveValue(2);
    expect(screen.getByLabelText("Hospital")).toHaveValue("1");
  });

  it("asks the follow-up question for missing fields", () => {
    render(<ParsedDetailsForm request={parsed} hospitals={hospitals} submitLabel="Confirm" onSubmit={() => {}} />);
    expect(screen.getByRole("status")).toHaveTextContent("Which phone number should the donor call?");
  });

  it("submits the edited values", async () => {
    const onSubmit = vi.fn();
    render(<ParsedDetailsForm request={parsed} hospitals={hospitals} submitLabel="Confirm" onSubmit={onSubmit} />);
    await userEvent.click(screen.getByRole("radio", { name: "AB-" }));
    await userEvent.selectOptions(screen.getByLabelText("Hospital"), "2");
    await userEvent.type(screen.getByLabelText("Phone for the donor to call"), "01712345678");
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));
    const values = onSubmit.mock.calls[0][0];
    expect(toPayload(values)).toEqual({
      blood_group: "AB-",
      units: 2,
      hospital_id: 2,
      needed_by: "2026-11-01T16:00:00.000Z",
      urgency: "normal",
      contact_phone: "01712345678",
    });
  });

  it("starts empty for the structured form", () => {
    expect(initialValues(null)).toEqual({
      blood_group: "",
      units: "",
      hospital_id: "",
      needed_by: "",
      urgency: "normal",
      contact_phone: "",
    });
  });
});
