import { Field, Input, Textarea } from "@/components/ui/primitives";

export type DtrRow = {
  id: string;
  employee_id: string;
  period_start: string;
  period_end: string;
  days_worked: string;
  hours_worked: string | null;
  late_minutes: number;
  undertime_minutes: number;
  overtime_hours: string;
  absences: string;
  remarks: string | null;
  attachment_path: string | null;
  status: string;
  review_comment: string | null;
};

/** Fields shared by the employee form and the HR "add for an employee" form. */
export function DtrFields({ start, end }: { start: string; end: string }) {
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Cut-off from" htmlFor="period_start" name="period_start" required>
          <Input id="period_start" name="period_start" type="date" defaultValue={start} required />
        </Field>
        <Field label="Cut-off to" htmlFor="period_end" name="period_end" required>
          <Input id="period_end" name="period_end" type="date" defaultValue={end} required />
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Days worked" htmlFor="days_worked" name="days_worked" required>
          <Input id="days_worked" name="days_worked" inputMode="decimal" required placeholder="e.g. 11" />
        </Field>
        <Field label="Hours worked" htmlFor="hours_worked" name="hours_worked" hint="Optional">
          <Input id="hours_worked" name="hours_worked" inputMode="decimal" placeholder="e.g. 88" />
        </Field>
        <Field label="Late (minutes)" htmlFor="late_minutes" name="late_minutes">
          <Input id="late_minutes" name="late_minutes" inputMode="numeric" defaultValue="0" />
        </Field>
        <Field label="Undertime (minutes)" htmlFor="undertime_minutes" name="undertime_minutes">
          <Input id="undertime_minutes" name="undertime_minutes" inputMode="numeric" defaultValue="0" />
        </Field>
        <Field label="Overtime (hours)" htmlFor="overtime_hours" name="overtime_hours">
          <Input id="overtime_hours" name="overtime_hours" inputMode="decimal" defaultValue="0" />
        </Field>
        <Field label="Absences (days)" htmlFor="absences" name="absences">
          <Input id="absences" name="absences" inputMode="decimal" defaultValue="0" />
        </Field>
      </div>
      <Field label="Remarks" htmlFor="remarks" name="remarks" hint="Optional, e.g. 2 days on official travel to Cebu">
        <Textarea id="remarks" name="remarks" maxLength={1000} />
      </Field>
      <Field label="DTR file" htmlFor="attachment" name="attachment" hint="Scanned DTR or biometric export · PDF, JPG, PNG or DOCX · up to 10 MB">
        <Input id="attachment" name="attachment" type="file" accept=".pdf,.jpg,.jpeg,.png,.docx" />
      </Field>
    </>
  );
}
