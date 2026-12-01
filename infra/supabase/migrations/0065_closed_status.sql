-- A job the employer has closed, sorted just above rejected.
alter type public.application_status add value 'closed' after 'rejected';
