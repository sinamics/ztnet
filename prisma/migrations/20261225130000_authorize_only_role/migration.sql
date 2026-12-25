-- Organization role that can only authorize and rename devices. Existing rows are not touched.
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'AUTHORIZE_ONLY' BEFORE 'USER';
