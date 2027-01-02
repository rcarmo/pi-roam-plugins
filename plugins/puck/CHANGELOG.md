# Changelog

## [0.1.0] - 2027-01-02

- Edit multiple artboards in revisioned Design canvas Things and `.puck.json` files.
- Insert Elanor and shared catalogue components, place inert SVG artwork, and export design JSON or offline HTML.
- Inspect saved designs, preview batches and make revision-checked edits from Code Mode.
- File saves use a temporary copy. Other users may be able to read that copy or the replacement: a private `0600` file can become `0644`, and custom access control lists (ACLs) are not preserved.
- Puck can overwrite an edit another app makes after the last revision check. **Save as** can overwrite a destination another app creates after Puck checks the name is free.
