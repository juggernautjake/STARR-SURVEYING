# Part 107 (UAG) exam-prep course — build plan

Owner goal (2026-12-11): pass the FAA Part 107 knowledge test (UAG) the second week of
January 2027 and become a professional drone operator for Starr Surveying. The course should
work like the FS exam-prep course (lessons, videos, question generators, banks, quizzes,
practice questions, mock exams), smaller in scope.

## What already exists

- `seeds/369_faa_part107.sql`: 7 modules, 41 lessons, 225 questions, 196 flashcards in the
  generic `learning_modules` system (`acc_course_id = 'faa-part107'`). 29 figures are still
  "Figure (to be added)" placeholders.
- `seeds/040_drone.sql`: the drone *surveying* module (photogrammetry, GCPs, LiDAR, volumes).
  This is the "professional operator" half and stays separate from exam prep.
- The FS course (`fs_study_modules`, `question_bank` with `exam_category`, `problem_templates`,
  flashcards `fs:<module>`, `fs_reference_docs`) plus `app/admin/learn/exam-prep/sit/*`
  and `scripts/export-fs-course.mjs`, which exports it as JSON into the Lantern course pack.

## Fixed in this branch

- The exam blueprint. The FAA's August 2025 Airman Testing Community Advisory made the
  FAA-S-ACS-10B percentage table obsolete from September 29, 2025 and pointed to the PSI
  applicant bulletin. Current weights as reported: Regulations ~48%, Operations ~25%,
  Airspace ~20%, Weather ~5%, Loading & Performance ~2%. The seed taught the old table
  (Operations 35-45% "the largest") in lessons, a flashcard and a graded question.
  All of those are corrected.

## Still to build, in order

1. **Track parity with FS.** Add a Part 107 exam-prep track beside SIT/RPLS on
   `/admin/learn/exam-prep`: module list with weights, module pages, quiz, 60-question /
   120-minute mock exam drawn by blueprint weight, flashcards, weak-area tracking.
   Decide: generalize the `fs_*` tables with an exam key, or a parallel `p107_*` set.
2. **Question bank to ~600.** Weighted by the blueprint: ~290 Regulations, ~150 Operations,
   ~120 Airspace/charts, ~30 Weather, ~10 Loading. Every question cites its 14 CFR section
   or handbook (study_references), like the FS bank.
3. **Generators** (`problemTemplates` style, seeded, validated):
   - sectional-chart altitude reads (MSL vs AGL; "can I fly here, how high")
   - airspace class at a point and whether LAANC/authorization is needed
   - METAR/TAF decode (wind, visibility, ceiling, can-I-fly verdict)
   - density altitude and its performance effect
   - load factor in a banked turn (1/cos(bank)) and stall-speed increase
   - weight & balance / CG with payload
   - 107.51 limits scenarios (altitude near a structure, visibility, cloud clearance)
   - accident-report decision (serious injury, $500 property threshold, 10 days)
4. **Chart images.** Since October 26, 2026 the UAG shows current sectional excerpts that are
   not in the CT-8080-2H supplement. Build a chart-drill set from current FAA sectionals
   (public domain) with point-and-ask questions; replace the 29 figure placeholders.
5. **Videos.** One short narrated video per lesson, made the same way as the FS lesson videos.
6. **Lantern export.** `scripts/export-part107-course.mjs` mirroring the FS exporter
   (modules, questions, templates, flashcards, glossary, references → JSON).
   Blocked: the Lantern repo is on the owner's computer and was not reachable from the
   cloud session on 2026-12-11.
7. **After the test: operator skills.** Link the drone-surveying module (040) and add a
   flight-practice log, preflight/postflight checklists, LAANC walkthrough, and a mission
   planning lab tied to Starr jobs.

## Sources

- FAA Airman Testing Community Advisory, Aug 2025:
  https://www.faa.gov/training_testing/testing/community_advisory_August_2025.pdf
- FAA advisory on chart images from Oct 26, 2026:
  https://www.faa.gov/training_testing/testing/September_2026_Special_Edition.pdf
- Remote Pilot ACS: https://www.faa.gov/training_testing/testing/acs/uas_acs.pdf
- Remote Pilot Study Guide FAA-G-8082-22:
  https://www.faa.gov/sites/faa.gov/files/uas/resources/policy_library/remote_pilot_study_guide.pdf
- UAG sample questions:
  https://www.faa.gov/sites/faa.gov/files/training_testing/testing/test_questions/uag_questions.pdf
