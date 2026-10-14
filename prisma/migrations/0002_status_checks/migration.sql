-- GENERATED FILE — do not edit by hand.
-- Source: src/shared/status-registry.ts (values) + status-constraints.ts (columns).
-- Regenerate: npm run db:generate
-- 36 vocabularies across 38 guarded columns.
--
-- A CHECK evaluates to UNKNOWN for NULL and PostgreSQL treats that as
-- passing, so nullable columns are guarded without a NOT NULL clause.

ALTER TABLE "appointments" ADD CONSTRAINT "ck_appointments_state" CHECK ("state" IN ('Confirmed', 'Unconfirmed', 'Missed'));
ALTER TABLE "appointments" ADD CONSTRAINT "ck_appointments_appointmentType" CHECK ("appointmentType" IN ('Regular visit', 'Follow up visit', 'Investigation review'));
ALTER TABLE "encounters" ADD CONSTRAINT "ck_encounters_state" CHECK ("state" IN ('Scheduled', 'Checked in', 'In progress', 'Completed', 'Cancelled'));
ALTER TABLE "encounters" ADD CONSTRAINT "ck_encounters_referredTo" CHECK ("referredTo" IN ('Within this Facility', 'To Another Facility'));
ALTER TABLE "beds" ADD CONSTRAINT "ck_beds_status" CHECK ("status" IN ('Occupied', 'Available', 'Cleaning', 'Reserved'));
ALTER TABLE "admissions" ADD CONSTRAINT "ck_admissions_dischargeType" CHECK ("dischargeType" IN ('Normal discharge', 'Refer to another facility', 'Deceased'));
ALTER TABLE "clinical_tasks" ADD CONSTRAINT "ck_clinical_tasks_status" CHECK ("status" IN ('Due', 'Overdue', 'Completed'));
ALTER TABLE "clinical_tasks" ADD CONSTRAINT "ck_clinical_tasks_category" CHECK ("category" IN ('Temperature', 'Blood pressure', 'Pulse', 'Respiratory rate', 'Oxygen saturation', 'Weight', 'Fluid balance', 'Medication'));
ALTER TABLE "mar_entries" ADD CONSTRAINT "ck_mar_entries_status" CHECK ("status" IN ('Due', 'Administered', 'Not administered'));
ALTER TABLE "medical_history_entries" ADD CONSTRAINT "ck_medical_history_entries_status" CHECK ("status" IN ('Active', 'Chronic', 'Resolved'));
ALTER TABLE "fluid_entries" ADD CONSTRAINT "ck_fluid_entries_direction" CHECK ("direction" IN ('Input', 'Output'));
ALTER TABLE "vital_readings" ADD CONSTRAINT "ck_vital_readings_avpu" CHECK ("avpu" IN ('A', 'V', 'P', 'U'));
ALTER TABLE "lab_requests" ADD CONSTRAINT "ck_lab_requests_state" CHECK ("state" IN ('Open Request', 'Specimen taken', 'Received', 'Result filled', 'Awaiting approval', 'Approved', 'Rejected', 'Cancelled'));
ALTER TABLE "lab_requests" ADD CONSTRAINT "ck_lab_requests_orderedVia" CHECK ("orderedVia" IN ('Laboratory module', 'Chart/SOAP', 'Patient profile'));
ALTER TABLE "lab_requests" ADD CONSTRAINT "ck_lab_requests_priority" CHECK ("priority" IN ('Routine', 'Urgent', 'STAT'));
ALTER TABLE "lab_results" ADD CONSTRAINT "ck_lab_results_flag" CHECK ("flag" IN ('Abnormal High', 'Abnormal Low', 'Normal'));
ALTER TABLE "imaging_requests" ADD CONSTRAINT "ck_imaging_requests_state" CHECK ("state" IN ('Open request', 'Captured', 'Awaiting', 'Approved', 'Rejected'));
ALTER TABLE "imaging_requests" ADD CONSTRAINT "ck_imaging_requests_orderedVia" CHECK ("orderedVia" IN ('Imaging module', 'Chart/SOAP', 'Patient profile'));
ALTER TABLE "prescriptions" ADD CONSTRAINT "ck_prescriptions_state" CHECK ("state" IN ('Open', 'Filled', 'Completed', 'Substituted', 'Cancelled'));
ALTER TABLE "prescriptions" ADD CONSTRAINT "ck_prescriptions_writtenVia" CHECK ("writtenVia" IN ('Encounter Chart/SOAP', 'Patient regimen tab', 'Pharmacy module'));
ALTER TABLE "prescriptions" ADD CONSTRAINT "ck_prescriptions_origin" CHECK ("origin" IN ('Internal', 'External'));
ALTER TABLE "procedure_requests" ADD CONSTRAINT "ck_procedure_requests_status" CHECK ("status" IN ('Open', 'Started', 'Concluded', 'Cancelled'));
ALTER TABLE "procedure_requests" ADD CONSTRAINT "ck_procedure_requests_orderedVia" CHECK ("orderedVia" IN ('Procedure module', 'Patient profile'));
ALTER TABLE "procedure_notes" ADD CONSTRAINT "ck_procedure_notes_noteType" CHECK ("noteType" IN ('Pre-procedure', 'Findings', 'Post-procedure'));
ALTER TABLE "procedure_requests" ADD CONSTRAINT "ck_procedure_requests_billing" CHECK ("billing" IN ('Bill Now', 'Bill Later'));
ALTER TABLE "consumable_requests" ADD CONSTRAINT "ck_consumable_requests_state" CHECK ("state" IN ('Open', 'Filled', 'Completed', 'Cancelled'));
ALTER TABLE "claims" ADD CONSTRAINT "ck_claims_state" CHECK ("state" IN ('Draft', 'Open', 'Paid'));
ALTER TABLE "bill_lines" ADD CONSTRAINT "ck_bill_lines_category" CHECK ("category" IN ('Lab', 'Procedure', 'Radiology', 'Drug', 'Consumable', 'Nursing', 'Misc'));
ALTER TABLE "fee_items" ADD CONSTRAINT "ck_fee_items_category" CHECK ("category" IN ('Lab', 'Procedure', 'Radiology', 'Drug', 'Consumable', 'Nursing', 'Misc'));
ALTER TABLE "patients" ADD CONSTRAINT "ck_patients_billingProfile" CHECK ("billingProfile" IN ('Private', 'Insurance'));
ALTER TABLE "invoices" ADD CONSTRAINT "ck_invoices_billingProfile" CHECK ("billingProfile" IN ('Private', 'Insurance'));
ALTER TABLE "medical_reports" ADD CONSTRAINT "ck_medical_reports_state" CHECK ("state" IN ('Open', 'Approved', 'Cancelled'));
ALTER TABLE "resources" ADD CONSTRAINT "ck_resources_kind" CHECK ("kind" IN ('Location', 'Device'));
ALTER TABLE "patients" ADD CONSTRAINT "ck_patients_sex" CHECK ("sex" IN ('Male', 'Female'));
ALTER TABLE "allergens" ADD CONSTRAINT "ck_allergens_category" CHECK ("category" IN ('Drug', 'Food', 'Environmental', 'Other'));
ALTER TABLE "allergens" ADD CONSTRAINT "ck_allergens_severity" CHECK ("severity" IN ('Mild', 'Moderate', 'Severe'));
ALTER TABLE "antenatal_enrollments" ADD CONSTRAINT "ck_antenatal_enrollments_reason" CHECK ("reason" IN ('Routine', 'Complication'));
ALTER TABLE "antenatal_enrollments" ADD CONSTRAINT "ck_antenatal_enrollments_lmpSource" CHECK ("lmpSource" IN ('Patient', 'Scan', 'Unknown'));
