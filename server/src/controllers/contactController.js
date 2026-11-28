import { z } from 'zod';
import { Contact, AuditLog } from '../models/index.js';
import { buildPaginationMeta, parsePagination } from '../utils/pagination.js';

const contactSchema = z
  .object({
    contactType: z.enum(['SPONSOR', 'VENDOR', 'SPEAKER', 'MENTOR']),
    organizationName: z.string().min(2),
    primaryContactName: z.string().optional(),
    email: z.string().email().optional().or(z.literal('')),
    phone: z.string().optional(),
    servicesOffered: z.string().optional(),
    pricingNotes: z.string().optional(),
    leadTimeDays: z.number().optional(),
    rating: z.number().min(1).max(5).optional(),
    notes: z.string().optional(),
  })
  .strict();

const updateContactSchema = contactSchema.partial().strict();

export async function listContacts(req, res, next) {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20 });
    const filter = {
      clubId: req.club._id,
    };
    if (req.query.type && req.query.type !== 'ALL') {
      filter.contactType = req.query.type;
    }

    const [contacts, total] = await Promise.all([
      Contact.find(filter)
        .sort({ rating: -1, organizationName: 1, _id: 1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Contact.countDocuments(filter),
    ]);

    return res.json({
      success: true,
      data: {
        contacts,
        pagination: buildPaginationMeta({ page, limit, total }),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function createContact(req, res, next) {
  try {
    const data = contactSchema.parse(req.body);
    const clubCampusId = req.club.campusId || null;

    const contact = await Contact.create({
      campusId: clubCampusId,
      clubId: req.club._id,
      ...data,
    });

    await AuditLog.create({
      campusId: clubCampusId,
      clubId: req.club._id,
      actorId: req.user._id,
      action: 'CONTACT_ADDED',
      targetType: 'Contact',
      targetId: contact._id,
      metadata: { organizationName: contact.organizationName, type: contact.contactType },
    });

    return res.status(201).json({
      success: true,
      data: { contact },
    });
  } catch (err) {
    next(err);
  }
}

export async function updateContact(req, res, next) {
  try {
    const validated = updateContactSchema.parse(req.body);
    if (Object.keys(validated).length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'EMPTY_UPDATE', message: 'No valid contact fields provided for update.' },
      });
    }

    const contact = await Contact.findOneAndUpdate(
      {
        _id: req.params.id,
        clubId: req.club._id,
      },
      { $set: validated },
      { new: true, runValidators: true }
    );

    if (!contact) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Contact not found.' },
      });
    }

    await AuditLog.create({
      campusId: req.club.campusId || null,
      clubId: req.club._id,
      actorId: req.user._id,
      action: 'CONTACT_UPDATED',
      targetType: 'Contact',
      targetId: contact._id,
      metadata: { updatedFields: Object.keys(validated) },
    });

    return res.json({
      success: true,
      data: { contact },
    });
  } catch (err) {
    next(err);
  }
}
