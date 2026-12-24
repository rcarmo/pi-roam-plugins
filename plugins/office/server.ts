// Server facet for `rcarmo.office`: registers Office & tabular MIME types (`FileTypes`)
// so `pi.files` download streams serve `.docx`, `.odt`, `.xlsx`, `.ods`, `.xls`, `.pptx`, `.odp`, and `.tsv` accurately.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { fileTypes } from "@earendil-works/pi-roam/v1/files";
import { OFFICE_FILE_TYPES } from "./contract.ts";

export default defineFacet((_host, self) => {
	fileTypes(self, OFFICE_FILE_TYPES);
});
