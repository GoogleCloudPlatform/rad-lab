import { pushPubSubMsg } from "@/utils/api"
import { envOrFail } from "@/utils/env"
import { withAuth } from "@/utils/middleware"
import { AuthedNextApiHandler, DEPLOYMENT_ACTIONS } from "@/utils/types"
import { NextApiResponse } from "next"

import {
  deleteDocByFieldValue,
  getDocsByField,
  saveDocument,
} from "@/utils/Api_SeverSideCon"

const gcpProjectId = envOrFail(
  "NEXT_PUBLIC_GCP_PROJECT_ID",
  process.env.NEXT_PUBLIC_GCP_PROJECT_ID,
)
const serviceAccountEmail = envOrFail(
  "NEXT_PUBLIC_GCP_SERVICE_ACCOUNT_EMAIL",
  process.env.NEXT_PUBLIC_GCP_SERVICE_ACCOUNT_EMAIL,
)

const ADMIN_ONLY_SETTING_VARIABLES = [
  "billing_account_id",
  "organization_id",
  "folder_id",
  "mail_server_email",
  "mail_server_password",
] as const

const getSettings = async (
  req: AuthedNextApiHandler,
  res: NextApiResponse,
) => {
  const { isAdmin, email } = req.user

  if (!email) {
    return res.status(401).json({ message: "Unauthorized" })
  }

  const settings = await getDocsByField("settings", "projectId", gcpProjectId)
  const doc = settings[0] ?? null

  if (!doc || isAdmin) {
    return res.status(200).json({ settings: doc })
  }

  const safeVariables =
    doc.variables && typeof doc.variables === "object"
      ? { ...doc.variables }
      : {}
  for (const key of ADMIN_ONLY_SETTING_VARIABLES) {
    delete safeVariables[key]
  }

  return res.status(200).json({
    settings: {
      ...doc,
      variables: safeVariables,
    },
  })
}

const createSettings = async (
  req: AuthedNextApiHandler,
  res: NextApiResponse,
) => {
  const { isAdmin, email } = req.user

  if (!isAdmin) {
    return res.status(403).json({ message: "Forbidden" })
  }

  delete req.body.email
  const body = {
    projectId: gcpProjectId,
    createdBy: email,
    variables: {
      ...req.body,
    },
  }
  await deleteDocByFieldValue("settings", "projectId", gcpProjectId)
  const data = await saveDocument("settings", body)

  const pubSubData = {
    projectId: gcpProjectId,
    bucketName: `rad-lab-${gcpProjectId}`,
    feature: DEPLOYMENT_ACTIONS.SETTINGS,
    serviceAccount: serviceAccountEmail,
  }

  try {
    await pushPubSubMsg(pubSubData)
  } catch (error) {
    console.error(error)
  }

  return res.status(200).json({ data })
}

const handler = async (req: AuthedNextApiHandler, res: NextApiResponse) => {
  try {
    if (req.method === "GET") return getSettings(req, res)
    if (req.method === "POST") return createSettings(req, res)
    return res.status(405).json({ message: "Method Not Allowed" })
  } catch (error) {
    console.error(error)
    return res.status(500).json({ message: "Internal Server Error" })
  }
}

export default withAuth(handler)
