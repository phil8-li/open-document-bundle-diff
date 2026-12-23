// Fictional school enrollment packet. Content keys stand in for real file hashes.

const FOLDERS = { forms: 'Forms', policies: 'Policies', staff: 'Staff' }

const text = {
  'enroll-1': ['Enrollment form', 'Child’s full name', 'Home address', 'Return by March 28'],
  'enroll-2': ['Enrollment form', 'Child’s full name', 'Home address', 'Emergency contact', 'Return by April 30'],
  'health-1': ['Health form', 'Allergies', 'Doctor’s phone number'],
  'health-2': ['Health form', 'Allergies', 'Medicines taken at school', 'Doctor’s phone number'],
  'bus-1': ['Bus request', 'Stop closest to home', 'Morning, afternoon or both'],
  'conduct-1': ['Code of conduct', 'Be kind', 'Arrive on time'],
  'privacy-1': ['Privacy notice', 'We keep records for 7 years'],
  'privacy-2': ['Privacy notice', 'We keep records for 5 years', 'Ask the office for a copy'],
  'contacts-1': ['Contact list', 'Front office: ext. 100', 'Nurse: ext. 114'],
  'calendar-1': ['Staff calendar', 'Training day: March 14'],
  'guide-1': ['Volunteer guide', 'Sign in at the front desk', 'Wear your badge'],
  'meal-1': ['Meal plan', 'Lunch is free for every student'],
}

const file = (id, label, content) => ({ id, label, content })
const folder = (id, items, complete = true) => ({ id, complete, sealed: id === 'policies', items })
const version = (n, name, complete, forms, policies, staff) => ({
  name,
  manifest: {
    scope: 'riverside-school',
    bundle: 'enrollment-packet',
    version: `${n}`,
    revision: `r${n}`,
    parentRevision: n === 1 ? null : `r${n - 1}`,
    complete: true,
    partitions: [folder('forms', forms), folder('policies', policies), folder('staff', staff, complete)],
  },
})

const versions = [
  version(1, 'March 3', true,
    [file('enroll', 'Enrollment form.pdf', 'enroll-1'), file('health', 'Health form.pdf', 'health-1'), file('bus', 'Bus request.pdf', 'bus-1')],
    [file('conduct', 'Code of conduct.pdf', 'conduct-1'), file('privacy', 'Privacy notice.pdf', 'privacy-1')],
    [file('contacts', 'Contact list.xlsx', 'contacts-1'), file('calendar', 'Staff calendar.xlsx', 'calendar-1'), file('guide', 'Volunteer guide.pdf', 'guide-1')]),
  version(2, 'April 7', true,
    [file('enroll', 'Enrollment form 2026.pdf', 'enroll-2'), file('health', 'Health form.pdf', 'health-1'), file('bus', 'Bus pass request.pdf', 'bus-1'), file('guide', 'Volunteer guide.pdf', 'guide-1'), file('meal', 'Meal plan.pdf', 'meal-1')],
    [file('conduct', 'Code of conduct.pdf', 'conduct-1'), file('privacy', 'Privacy notice.pdf', 'privacy-2')],
    [file('contacts', 'Contact list.xlsx', 'contacts-1')]),
  version(3, 'May 12', false,
    [file('enroll', 'Enrollment form 2026.pdf', 'enroll-2'), file('health', 'Health form.pdf', 'health-2'), file('bus', 'Bus pass request.pdf', 'bus-1'), file('guide', 'Volunteer guide.pdf', 'guide-1')],
    [file('privacy', 'Privacy notice.pdf', 'privacy-2')],
    []),
  version(4, 'June 9', true,
    [file('enroll', 'Enrollment form 2026.pdf', 'enroll-2'), file('health', 'Health form.pdf', 'health-2'), file('bus', 'Bus pass request.pdf', 'bus-1'), file('guide', 'Volunteer guide.pdf', 'guide-1')],
    [file('privacy', 'Privacy notice.pdf', 'privacy-2')],
    [file('contacts', 'Contact list.xlsx', 'contacts-1'), file('meal', 'Meal plan.pdf', 'meal-1')]),
]

const page = (index, content, title, extra) => ({ index, content, title, ...extra })
const handbook = {
  name: 'Family handbook.pdf',
  before: {
    document: 'handbook', version: '1', complete: true,
    pages: [
      page(0, 'cover', 'Family handbook'), page(1, 'welcome', 'Welcome'), page(2, 'blank', ''),
      page(3, 'hours-1', 'School hours: 8:30 to 3:00'), page(4, 'rules', 'Classroom rules'), page(5, 'map', 'Campus map'),
      page(6, 'blank', ''), page(7, 'scan', 'Signed letter (scan)', { text: 'Dear farnilies', extractor: 'ocr 1.0' }),
    ],
  },
  after: {
    document: 'handbook', version: '2', complete: true,
    pages: [
      page(0, 'cover', 'Family handbook'), page(1, 'letter', 'Letter from the principal'), page(2, 'welcome', 'Welcome'),
      page(3, 'blank', ''), page(4, 'hours-2', 'School hours: 8:15 to 2:45'), page(5, 'map', 'Campus map', { rotation: 90 }),
      page(6, 'scan', 'Signed letter (scan)', { text: 'Dear families', extractor: 'ocr 2.0' }), page(7, 'rules', 'Classroom rules'),
    ],
  },
}

const listing = (n, items) => ({ scope: 'riverside-school', bundle: 'imported-packet', version: `${n}`, complete: true, items })
const imported = {
  before: listing(1, [
    file('101', 'Enrollment form.pdf', 'enroll-2'), file('102', 'Field trip slip.pdf', 'trip-1'),
    file('103', 'Map north.pdf', 'map-1'), file('104', 'Map south.pdf', 'map-1'), file('105', 'Fee list.xlsx', 'fees-1'),
  ]),
  after: listing(2, [
    file('doc-a7', 'Enrollment form (final).pdf', 'enroll-2'), file('doc-b2', 'Field trip slip.pdf', 'trip-1'),
    file('doc-c9', 'Map north.pdf', 'map-1'), file('doc-d4', 'Map gym.pdf', 'map-1'), file('doc-e1', 'Fee list.xlsx', 'fees-2'),
  ]),
}

export const sample = { folders: FOLDERS, text, versions, handbook, imported }
