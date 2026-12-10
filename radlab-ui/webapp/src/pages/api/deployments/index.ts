import {
  canAccessDeployment,
  getAllDocuments,
  getDocsByField,
  saveDocument,
  updateByField,
} from "@/utils/Api_SeverSideCon"
import { getBuildStatus, mergeVariables, pushPubSubMsg } from "@/utils/api"
import { envOrFail } from "@/utils/env"
import { configureEmailAndSend } from "@/utils/mailHandler"
import { withAuth } from "@/utils/middleware"
import {
  AuthedNextApiHandler,
  DEPLOYMENT_ACTIONS,
  DEPLOYMENT_STATUS,
  IBuild,
  IDeployment,
  IPubSubMsg,
} from "@/utils/types"
import { Timestamp } from "firebase-admin/firestore"
import { NextApiResponse } from "next"
import { v4 as uuidv4 } from "uuid"

const gcpProjectId = envOrFail(
  "NEXT_PUBLIC_GCP_PROJECT_ID",
  process.env.NEXT_PUBLIC_GCP_PROJECT_ID,
)

const createDeployment = async (
  req: AuthedNextApiHandler,
  res: NextApiResponse,
) => {
  const { email } = req.user

  if (!email) {
    return res.status(401).json({ message: "Unauthorized" })
  }

  const body = req.body
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    typeof body.module !== "string" ||
    !body.module.trim() ||
    !body.variables ||
    typeof body.variables !== "object" ||
    Array.isArray(body.variables)
  ) {
    return res.status(400).json({ message: "Invalid deployment payload" })
  }

  const uuid = uuidv4()
  const deploymentId = uuid.split("-")[0]?.substring(0, 4) ?? ""
  const moduleName = body.module.replace(/_/g, "-")
  const projectId = body.variables.project_id_prefix
    ? `${body.variables.project_id_prefix}-${deploymentId}`
    : `radlab-${moduleName}-${deploymentId}`
  const { billingId, variables } = await mergeVariables({
    ...body,
    module: body.module,
    deployedByEmail: email,
  })

  const newDeployment = {
    module: body.module,
    deploymentId,
    projectId,
    deployedByEmail: email,
    status: DEPLOYMENT_STATUS.QUEUED,
    variables,
    builds: [],
  }

  // @ts-ignore
  const response: IDeployment = await saveDocument("deployments", newDeployment)
  if (!response) {
    return res.status(500).json({ message: "Internal Server Error" })
  }

  const pubSubData: IPubSubMsg = {
    module: response.module,
    deploymentId,
    projectId: gcpProjectId,
    action: DEPLOYMENT_ACTIONS.CREATE,
    user: email,
    variables: {
      ...variables,
      billing_account_id: billingId,
      deployment_id: deploymentId,
    },
  }

  delete pubSubData.variables.resource_creator_identity

  try {
    await pushPubSubMsg(pubSubData)
  } catch (error) {
    console.error(error)
  }

  await configureEmailAndSend(
    "RAD Lab Module has been created for you!",
    response,
  )

  return res.status(200).json({ response })
}

const getDeployments = async (
  req: AuthedNextApiHandler,
  res: NextApiResponse,
) => {
  const { isAdmin, email } = req.user

  if (!email) {
    return res.status(401).json({ message: "Unauthorized" })
  }

  const deployments = (await getAllDocuments("deployments")) as IDeployment[]
  const accessibleDeployments = deployments.filter((deployment) =>
    canAccessDeployment(deployment, email, isAdmin),
  )
  const possiblyStaleDeployments = accessibleDeployments.filter(
    (deployment) => {
      return (
        deployment.status &&
        deployment.builds?.length &&
        [
          DEPLOYMENT_STATUS.QUEUED,
          DEPLOYMENT_STATUS.WORKING,
          DEPLOYMENT_STATUS.PENDING,
        ].includes(deployment.status)
      )
    },
  )

  if (!possiblyStaleDeployments.length) {
    return res.status(200).json({ deployments: accessibleDeployments })
  }

  const getBuilds: Promise<any>[] = []
  possiblyStaleDeployments.forEach((deployment: IDeployment) => {
    const mostRecentBuild =
      deployment.builds &&
      deployment.builds.sort(
        (a: IBuild, b: IBuild) => b.createdAt._seconds - a.createdAt._seconds,
      )[0]
    mostRecentBuild &&
      getBuilds.push(
        getBuildStatus(mostRecentBuild.buildId, deployment.deploymentId),
      )
  })

  let updateDoc: Promise<any>[] = []
  await Promise.all(getBuilds).then((cloudBuildRes: any) => {
    cloudBuildRes.forEach((cloudBuild: any) => {
      const updateData = {
        status: cloudBuild.status,
      }
      updateDoc.push(
        updateByField(
          "deployments",
          "deploymentId",
          cloudBuild.deploymentId,
          updateData,
        ),
      )
    })
  })

  await Promise.all(updateDoc)

  const deploymentsList = (await getAllDocuments(
    "deployments",
  )) as IDeployment[]

  return res.status(200).json({
    deployments: deploymentsList.filter((deployment) =>
      canAccessDeployment(deployment, email, isAdmin),
    ),
  })
}

const getDeploymentsByEmail = async (
  req: AuthedNextApiHandler,
  res: NextApiResponse,
  deployedByEmail: string,
) => {
  const { isAdmin, email } = req.user

  if (!isAdmin && email !== deployedByEmail) {
    return res.status(403).json({ message: "Forbidden" })
  }

  const deployments = (await getDocsByField(
    "deployments",
    "deployedByEmail",
    deployedByEmail,
  )) as IDeployment[]

  return res.status(200).json({ deployments })
}

const deleteDeployment = async (
  req: AuthedNextApiHandler,
  res: NextApiResponse,
) => {
  const { isAdmin, email } = req.user

  if (!email) {
    return res.status(401).json({ message: "Unauthorized" })
  }

  const rawIds: unknown = req.body?.deploymentIds
  if (
    !Array.isArray(rawIds) ||
    rawIds.length === 0 ||
    !(rawIds as unknown[]).every(
      (id): id is string => typeof id === "string" && id.trim().length > 0,
    )
  ) {
    return res.status(400).send("Missing deploymentIds from body")
  }

  const deploymentIds = Array.from(new Set(rawIds))
  const deployments: IDeployment[] = []

  for (const deploymentId of deploymentIds) {
    // @ts-ignore
    const [deployment] = (await getDocsByField(
      "deployments",
      "deploymentId",
      deploymentId,
    )) as IDeployment[]

    if (!deployment) {
      return res.status(400).json({ message: "Not found" })
    }

    if (!canAccessDeployment(deployment, email, isAdmin)) {
      return res.status(403).json({ message: "Forbidden" })
    }

    deployments.push(deployment)
  }

  for (const deployment of deployments) {
    const { deploymentId } = deployment
    const pubSubData: IPubSubMsg = {
      module: deployment.module,
      deploymentId,
      projectId: gcpProjectId,
      action: DEPLOYMENT_ACTIONS.DELETE,
      user: email,
      variables: {
        module_name: deployment.module,
        deployment_id: deploymentId,
      },
    }

    delete pubSubData.variables.resource_creator_identity
    await pushPubSubMsg(pubSubData)
    const now = Timestamp.now()
    deployment.deletedAt = {
      _seconds: now.seconds,
      _nanoseconds: now.nanoseconds,
    }
    await updateByField("deployments", "deploymentId", deploymentId, deployment)

    await configureEmailAndSend(
      "RAD Lab Module has been deleted for you!",
      deployment,
    )
  }

  return res.status(200).json({
    deploymentIds,
    deleted: true,
  })
}

const handler = async (req: AuthedNextApiHandler, res: NextApiResponse) => {
  const { deployedByEmail } = req.query

  try {
    if (req.method === "GET" && deployedByEmail)
      return getDeploymentsByEmail(req, res, deployedByEmail.toString())
    if (req.method === "GET") return getDeployments(req, res)
    if (req.method === "POST") return createDeployment(req, res)
    if (req.method === "DELETE") return deleteDeployment(req, res)
    return res.status(405).json({ message: "Method Not Allowed" })
  } catch (error) {
    console.error(error)
    return res.status(500).json({ message: "Internal Server Error" })
  }
}

export default withAuth(handler)
